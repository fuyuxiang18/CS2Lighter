import type { PersonalMatchStats } from 'csdm/common/types/personal-stats';
import type { CacheSelection } from './indexed-cache';
import type { CachedPlayerHabits, DemoDataCache } from 'csdm/common/types/demo-data-cache';
import { computePersonalMatchStats } from 'csdm/node/database/personal-stats/compute-personal-match-stats';
import { getDemoCacheDirectory } from './cache-directory';
import { DEMO_CACHE_SCHEMA_VERSION, deleteCacheFile, readCacheFile, writeCacheFile } from './cache-storage';
import { getDemoCacheDescriptor } from './demo-cache-descriptor';
import { buildDemoHabits } from './build-demo-habits';
import { getDemoCacheGeneration } from './invalidate-demo-cache';
import { demoCacheProgress } from './demo-cache-progress';
import { MatchImportIncompleteError, isMatchImportActive } from 'csdm/node/database/matches/match-import-state';
import {
  CACHE_CALCULATIONS,
  isDemoCacheCurrent,
  planCacheCalculations,
  spatialUpgradePlayers,
} from './cache-calculations';

const inFlight = new Map<string, { generation: number; promise: Promise<DemoDataCache> }>();
const failures = new Map<string, { checksum: string; message: string }>();
const controllers = new Map<string, AbortController>();
const cancelled = new Map<string, number>();
let buildQueue: Promise<unknown> = Promise.resolve();

export function getDemoCacheFailures() {
  return new Map(failures);
}

/** Uses small match metadata to validate a durable cache. Only a miss reads raw positions. */
export function cancelDemoCacheBuilds(checksums?: string[]) {
  for (const [checksum, controller] of controllers) {
    if (checksums && !checksums.includes(checksum)) continue;
    cancelled.set(checksum, getDemoCacheGeneration(checksum));
    controller.abort(new Error('Cache generation was cancelled. Retry to rebuild from saved match data.'));
  }
}

export function ensureDemoCache(
  checksum: string,
  demoPath?: string,
  options?: { retry?: boolean },
): Promise<DemoDataCache> {
  if (options?.retry) cancelled.delete(checksum);
  if (cancelled.get(checksum) === getDemoCacheGeneration(checksum))
    return Promise.reject(new Error('Cache generation was cancelled. Retry to rebuild from saved match data.'));
  const existing = inFlight.get(checksum);
  const generation = getDemoCacheGeneration(checksum);
  if (existing?.generation === generation) return existing.promise;
  const promise = readOrBuild(checksum, demoPath).finally(() => {
    if (inFlight.get(checksum)?.promise === promise) inFlight.delete(checksum);
  });
  inFlight.set(checksum, { generation, promise });
  return promise;
}

async function readOrBuild(checksum: string, demoPath?: string): Promise<DemoDataCache> {
  let filePath = demoPath ?? checksum;
  try {
    const readGeneration = getDemoCacheGeneration(checksum);
    const descriptor = await getDemoCacheDescriptor(checksum);
    filePath = descriptor.match.demoPath;
    const directory = await getDemoCacheDirectory();
    demoCacheProgress.directory(directory);
    const saved = await readCacheFile(directory.path, checksum);
    if (readGeneration !== getDemoCacheGeneration(checksum))
      throw new Error('Match data changed while reading its cache.');
    if (saved && isDemoCacheCurrent(saved, descriptor.revision)) {
      failures.delete(filePath);
      return saved;
    }
    // Multiple imports may insert concurrently, but raw-position aggregation has a bounded memory footprint.
    demoCacheProgress.update(filePath, 'caching');
    const controller = new AbortController();
    controllers.set(checksum, controller);
    const started = performance.now();
    const build = buildQueue
      .catch(() => {})
      .then(async () => {
        controller.signal.throwIfAborted();
        const generation = getDemoCacheGeneration(checksum);
        const current = await getDemoCacheDescriptor(checksum);
        const reusable = readGeneration === generation ? saved : undefined;
        const plan = planCacheCalculations(reusable, current.revision);
        const metrics = plan.metrics ? await computePersonalMatchStats(checksum) : reusable!.metrics;
        controller.signal.throwIfAborted();
        let habitsBySteamId: DemoDataCache['habitsBySteamId'];
        if (!plan.habits) habitsBySteamId = reusable!.habitsBySteamId;
        else if (reusable?.revision === current.revision && (reusable.calculations?.habits ?? 1) === 1) {
          const changed = spatialUpgradePlayers(reusable, metrics);
          habitsBySteamId = changed.length
            ? { ...reusable.habitsBySteamId, ...(await buildDemoHabits(current.match, controller.signal, changed)) }
            : reusable.habitsBySteamId;
        } else {
          habitsBySteamId = await buildDemoHabits(current.match, controller.signal, metrics);
        }
        controller.signal.throwIfAborted();
        const fresh = await getDemoCacheDescriptor(checksum);
        if (generation !== getDemoCacheGeneration(checksum) || current.revision !== fresh.revision) {
          throw new Error('Match data changed while its cache was being generated; retry to use the latest data.');
        }
        const cache: DemoDataCache = {
          format: 'cs2-parser-demo-data',
          schemaVersion: DEMO_CACHE_SCHEMA_VERSION,
          checksum,
          revision: current.revision,
          generatedAt: new Date().toISOString(),
          calculations: { ...CACHE_CALCULATIONS },
          match: current.match,
          habitsBySteamId,
          metrics,
        };
        controller.signal.throwIfAborted();
        await writeCacheFile(directory.path, cache, generation);
        if (generation !== getDemoCacheGeneration(checksum)) {
          await deleteCacheFile(directory.path, checksum);
          throw new Error('Match was removed while its cache was being saved.');
        }
        return cache;
      })
      .finally(() => {
        if (controllers.get(checksum) === controller) controllers.delete(checksum);
      });
    buildQueue = build;
    const cache = await build;
    logger.log(`Import timing ${checksum}: cache ${Math.round(performance.now() - started)} ms including queue wait`);
    failures.delete(filePath);
    return cache;
  } catch (error) {
    if (error instanceof MatchImportIncompleteError && isMatchImportActive(error.checksum)) throw error;
    const message = error instanceof Error ? error.message : String(error);
    failures.set(filePath, { checksum, message });
    demoCacheProgress.update(filePath, 'failed', { reason: 'cache', message });
    throw error;
  }
}

/** Reading saved summaries is page-local work. Only missing/stale caches enter the global import gate. */
export async function loadDemoCaches(
  checksums: string[],
  onLoaded?: (cache: DemoDataCache, index: number, total: number) => void | Promise<void>,
  options?: {
    allowPartial?: boolean;
    selection?: CacheSelection;
    discardResults?: boolean;
    missingAtStartup?: boolean;
  },
): Promise<DemoDataCache[]> {
  const unique = [...new Set(checksums)];
  if (unique.length === 0) return [];
  const results: DemoDataCache[] = [];
  let firstError: unknown;
  let reporting = false;
  function track(filePath: string) {
    if (!reporting) {
      reporting = true;
      demoCacheProgress.begin();
    }
    demoCacheProgress.update(filePath, 'pending');
  }
  try {
    const directory = await getDemoCacheDirectory();
    const discovered = await Promise.allSettled(
      unique.map(async (checksum) => {
        // A different descriptor can keep discovery pending after this match was read.
        // Keep its generation from before that read, rather than accepting a later invalidation.
        const generation = getDemoCacheGeneration(checksum);
        return { ...(await getDemoCacheDescriptor(checksum)), generation };
      }),
    );
    const descriptors: (Awaited<ReturnType<typeof getDemoCacheDescriptor>> & { generation: number })[] = [];
    for (const result of discovered) {
      if (result.status === 'fulfilled') descriptors.push(result.value);
      else {
        firstError ??= result.reason;
        if (result.reason instanceof MatchImportIncompleteError && !isMatchImportActive(result.reason.checksum)) {
          const error = result.reason;
          demoCacheProgress.update(error.demoPath, 'failed', { reason: 'insertion', message: error.message });
        }
      }
    }
    // Bound the set of decoded summaries while consuming a career. Small pages also
    // keep old schema-3 hits available for immediate reuse by an incremental upgrade.
    // Startup already enumerated absent files. Report their entire workload before
    // the first build, even if reading and releasing it in multiple pages.
    if (options?.missingAtStartup) {
      for (const { match } of descriptors) if (!isMatchImportActive(match.checksum)) track(match.demoPath);
    }
    const pageSize = options?.discardResults ? 12 : descriptors.length || 1;
    for (let start = 0; start < descriptors.length; start += pageSize) {
      const page = descriptors.slice(start, start + pageSize);
      const entries: { match: DemoDataCache['match']; cache?: DemoDataCache; generation: number; tracked: boolean }[] =
        [];
      // Limit simultaneous file handles and zlib jobs. Consumption stays in request order.
      for (let i = 0; i < page.length; i += 4) {
        entries.push(
          ...(await Promise.all(
            page.slice(i, i + 4).map(async ({ match, revision, generation }) => {
              const saved = await readCacheFile(directory.path, match.checksum, options?.selection).catch(
                () => undefined,
              );
              const current = options?.selection
                ? !planCacheCalculations(saved, revision)[options.selection.section]
                : isDemoCacheCurrent(saved, revision);
              const cache = current && generation === getDemoCacheGeneration(match.checksum) ? saved : undefined;
              return { match, cache, generation, tracked: cache === undefined || !!options?.missingAtStartup };
            }),
          )),
        );
      }
      for (const entry of entries)
        if (entry.tracked && !options?.missingAtStartup && !isMatchImportActive(entry.match.checksum))
          track(entry.match.demoPath);
      for (const [index, entry] of entries.entries()) {
        const { match } = entry;
        try {
          if (isMatchImportActive(match.checksum)) throw new MatchImportIncompleteError(match.checksum, match.demoPath);
          if (entry.cache && entry.generation !== getDemoCacheGeneration(match.checksum)) {
            entry.cache = undefined;
            entry.tracked = true;
            track(match.demoPath);
          }
          const cache = entry.cache ?? (await ensureDemoCache(match.checksum, match.demoPath));
          // Reading one intact section does not repair a failed calculation or a
          // cancelled refresh of another section. Only a full read/build can clear it.
          if (!options?.selection) failures.delete(match.demoPath);
          if (onLoaded) {
            if (entry.tracked) demoCacheProgress.update(match.demoPath, 'profiling');
            await onLoaded(cache, start + index + 1, descriptors.length);
          }
          if (!options?.discardResults) results.push(cache);
          // A streaming consumer may merge thousands of games; release already consumed payloads.
          entry.cache = undefined;
          if (entry.tracked) demoCacheProgress.update(match.demoPath, 'completed');
        } catch (error) {
          firstError ??= error;
          if (error instanceof MatchImportIncompleteError && isMatchImportActive(error.checksum)) continue;
          if (entry.tracked) {
            demoCacheProgress.update(match.demoPath, 'failed', {
              reason: 'cache',
              message: error instanceof Error ? error.message : String(error),
            });
          }
        }
      }
    }
    if (firstError && !options?.allowPartial) throw firstError;
    return results;
  } finally {
    if (reporting) demoCacheProgress.end();
  }
}

/** Decode only this player's combat section. Migration uses the full reader to preserve existing heatmaps. */
export async function loadPlayerMetrics(
  checksums: string[],
  steamId: string,
  options?: { allowPartial?: boolean },
): Promise<PersonalMatchStats[]> {
  const facts: PersonalMatchStats[] = [];
  await loadDemoCaches(
    checksums,
    (cache) => {
      const player = cache.metrics.find((item) => item.steamId === steamId && item.checksum === cache.checksum);
      if (player) facts.push(player);
    },
    { ...options, selection: { section: 'metrics', steamId }, discardResults: true },
  );
  return facts;
}

export async function forEachPlayerHabits(
  checksums: string[],
  steamId: string,
  consume: (checksum: string, habits: CachedPlayerHabits) => void,
) {
  await loadDemoCaches(
    checksums,
    (cache) => {
      const player = cache.habitsBySteamId[steamId];
      if (player) consume(cache.checksum, player);
    },
    { allowPartial: true, selection: { section: 'habits', steamId }, discardResults: true },
  );
}

export async function retryFailedDemoCaches() {
  const failed = [...failures.values()];
  for (const failure of failed) cancelled.delete(failure.checksum);
  if (failed.length > 0) {
    const caches = await loadDemoCaches(failed.map((failure) => failure.checksum));
    // A repaired file may now be a cache hit. An explicit retry still clears its old visible failure.
    for (const cache of caches) demoCacheProgress.update(cache.match.demoPath, 'completed');
  }
}

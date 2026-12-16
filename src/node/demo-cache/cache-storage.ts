import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, writeFile, rename, rm, stat } from 'node:fs/promises';
import type { DemoDataCache } from 'csdm/common/types/demo-data-cache';
import { getDemoCacheGeneration, writeWithDemoCacheGeneration } from './cache-generation';
import { encodeIndexedCache, readIndexedCache, type CacheSelection } from './indexed-cache';

// The logical schema stays compatible. Storage encoding and calculation revisions are independent.
export const DEMO_CACHE_SCHEMA_VERSION = 3;
const memory = new Map<string, { stamp: string; bytes: number; cache: DemoDataCache }>();
const reads = new Map<string, Promise<DemoDataCache | undefined>>();
const memoryLimit = 64 * 1024 ** 2;
let memoryBytes = 0;

function forget(key: string) {
  memoryBytes -= memory.get(key)?.bytes ?? 0;
  memory.delete(key);
}
function invalidate(file: string) {
  for (const key of memory.keys()) if (key.startsWith(file + '\0')) forget(key);
  for (const key of reads.keys()) if (key.startsWith(file + '\0')) reads.delete(key);
}
function cachePath(directory: string, checksum: string) {
  if (!/^[a-f0-9]{1,64}$/.test(checksum)) throw new Error('Invalid demo cache checksum');
  return path.join(directory, checksum + '.json');
}

export async function readCacheFile(
  directory: string,
  checksum: string,
  selection?: CacheSelection,
): Promise<DemoDataCache | undefined> {
  const file = cachePath(directory, checksum);
  const key = file + '\0' + (selection ? selection.section + ':' + selection.steamId : 'full');
  const pending = reads.get(key);
  if (pending) return pending;
  const promise = readAndValidateCache(file, key, checksum, selection).finally(() => {
    if (reads.get(key) === promise) reads.delete(key);
  });
  reads.set(key, promise);
  return promise;
}

async function readAndValidateCache(
  file: string,
  key: string,
  checksum: string,
  selection?: CacheSelection,
): Promise<DemoDataCache | undefined> {
  try {
    const metadata = await stat(file);
    const stamp = [metadata.size, metadata.mtimeMs, metadata.ctimeMs, metadata.ino].join(':');
    const saved = memory.get(key);
    if (saved?.stamp === stamp) {
      memory.delete(key);
      memory.set(key, saved);
      return saved.cache;
    }
    forget(key);
    if (metadata.size > 192 * 1024 ** 2) return undefined;
    const handle = await open(file, 'r');
    let cache: DemoDataCache;
    let bytes = metadata.size;
    try {
      const indexed = await readIndexedCache(handle, metadata.size, checksum, DEMO_CACHE_SCHEMA_VERSION, selection);
      if (indexed) {
        cache = indexed.cache;
        bytes = indexed.decodedBytes;
      } else {
        // Files created through 0.8.0 use one checksum for their original JSON object.
        if (selection) {
          // Reuse the validated full file if a calculation upgrade needs other sections.
          const previous = await readCacheFile(path.dirname(file), checksum);
          if (!previous) return undefined;
          const { steamId, section } = selection;
          const habits = section === 'habits' ? previous.habitsBySteamId[steamId] : undefined;
          return {
            ...previous,
            metrics: section === 'metrics' ? previous.metrics.filter((item) => item.steamId === steamId) : [],
            habitsBySteamId: habits ? { [steamId]: habits } : {},
          };
        }
        const value: unknown = JSON.parse(await handle.readFile('utf8'));
        if (typeof value !== 'object' || value === null) return undefined;
        const legacy = value as Partial<DemoDataCache>;
        if (
          legacy.format !== 'cs2-parser-demo-data' ||
          legacy.schemaVersion !== DEMO_CACHE_SCHEMA_VERSION ||
          legacy.checksum !== checksum ||
          legacy.match?.checksum !== checksum ||
          typeof legacy.revision !== 'string' ||
          !legacy.habitsBySteamId ||
          !Array.isArray(legacy.metrics)
        )
          return undefined;
        const { contentHash, ...data } = legacy;
        if (contentHash !== createHash('sha256').update(JSON.stringify(data)).digest('hex')) return undefined;
        cache = legacy as DemoDataCache;
      }
    } finally {
      await handle.close();
    }
    while (memory.size > 0 && (memoryBytes + bytes > memoryLimit || memory.size >= 512)) {
      forget(memory.keys().next().value!);
    }
    if (bytes <= memoryLimit) {
      forget(key);
      memory.set(key, { stamp, bytes, cache });
      memoryBytes += bytes;
    }
    return cache;
  } catch (error) {
    forget(key);
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof SyntaxError) return undefined;
    throw error;
  }
}
export function writeCacheFile(
  directory: string,
  cache: DemoDataCache,
  generation = getDemoCacheGeneration(cache.checksum),
) {
  return writeWithDemoCacheGeneration(cache.checksum, generation, () => saveCacheFile(directory, cache));
}

async function saveCacheFile(directory: string, cache: DemoDataCache) {
  await mkdir(directory, { recursive: true });
  const destination = cachePath(directory, cache.checksum);
  const temporary = destination + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporary, await encodeIndexedCache(cache), { flag: 'wx' });
    await rename(temporary, destination);
    invalidate(destination);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function deleteCacheFile(directory: string, checksum: string) {
  const file = cachePath(directory, checksum);
  invalidate(file);
  await rm(file, { force: true });
}

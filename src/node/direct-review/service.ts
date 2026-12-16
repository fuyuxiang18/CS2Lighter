import type { DirectFolder, DirectLibrary, DirectReplay, DirectResult } from 'csdm/common/types/direct-review';
import {
  cacheBytes,
  cacheLimit,
  cacheUsage,
  cachedReplay,
  dropReplays,
  loadSummary,
  rememberReplay,
  storeSummary,
} from './cache';
import { decodeReplay, decodeSummary, type RoundWindow } from './data';
import { assertCurrent, discover, fingerprint, type DirectSource } from './library';
import { runReader } from './parser';

export { clearDirectCache } from './cache';

type Opened = { contentId: string; fingerprint: string; windows: RoundWindow[] };
const opened = new Map<string, Opened>();
let library = new Map<string, DirectSource>();
let generation = 0;

export function releaseDirectLibrary() {
  generation++;
  library.clear();
  opened.clear();
  dropReplays();
}

export async function scanDirectLibrary(folders: DirectFolder[], signal: AbortSignal): Promise<DirectLibrary> {
  // Revoke earlier IDs before the first await, including on a failed or cancelled rescan.
  const version = ++generation;
  library.clear();
  signal.throwIfAborted();
  const usage = await cacheUsage(signal);
  const { sources, issues } = await discover(folders, usage.names, signal);
  signal.throwIfAborted();
  if (version !== generation) throw new Error('direct-stale');
  library = sources;
  for (const id of opened.keys()) if (!sources.has(id)) opened.delete(id);
  const files = Array.from(sources.values(), ({ file }) => ({ ...file })).sort(
    (a, b) => b.modified - a.modified || a.path.localeCompare(b.path) || (a.entry ?? '').localeCompare(b.entry ?? ''),
  );
  return { files, issues, cacheBytes: usage.bytes, cacheLimit };
}

async function lookup(id: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const source = library.get(id);
  if (!source) throw new Error('direct-stale');
  await assertCurrent(source);
  const args = ['-input', source.file.path];
  if (source.file.entry) args.push('-entry', source.file.entry);
  return { source, args };
}

export async function readDirectSummary(id: string, signal: AbortSignal, cachedOnly = false): Promise<DirectResult> {
  const { source, args } = await lookup(id, signal);
  const stamp = await fingerprint(source, signal);
  const existing = await loadSummary(id, stamp, signal);
  signal.throwIfAborted();
  if (!existing && cachedOnly) throw new Error('direct-expired');
  const record = existing ?? decodeSummary(await runReader(args, signal));
  signal.throwIfAborted();
  if (!existing) {
    // A raw demo's parser digest is the file fingerprint. For ZIPs, confirm the
    // container did not change between the initial hash and the parser's CRC pass.
    const observed = source.file.entry ? await fingerprint(source, signal) : record.contentId;
    if (observed !== stamp) throw new Error('direct-stale');
    await assertCurrent(source);
    if (library.get(id) !== source) throw new Error('direct-stale');
    await storeSummary(id, stamp, record, signal);
  }
  const bytes = await cacheBytes(signal);
  await assertCurrent(source);
  signal.throwIfAborted();
  if (library.get(id) !== source) throw new Error('direct-stale');
  opened.set(id, {
    contentId: record.contentId,
    fingerprint: stamp,
    windows: record.summary.rounds.map(({ number, startTick, endTick }) => ({ number, startTick, endTick })),
  });
  return { ...record, cached: !!existing, cacheBytes: bytes };
}

export async function readDirectReplay(id: string, round: number, signal: AbortSignal): Promise<DirectReplay> {
  const { source, args } = await lookup(id, signal);
  const active = opened.get(id);
  if (!active) throw new Error('direct-stale');
  const window = active.windows.find((item) => item.number === round);
  if (!window) throw new Error('direct-invalid');
  const key = active.contentId + ':' + round;
  const saved = cachedReplay(key);
  if (saved) {
    if ((await fingerprint(source, signal)) !== active.fingerprint) throw new Error('direct-stale');
    signal.throwIfAborted();
    if (library.get(id) !== source || active !== opened.get(id)) throw new Error('direct-stale');
    return saved;
  }
  args.push('-round', String(round), '-start-tick', String(window.startTick), '-end-tick', String(window.endTick));
  const parsed = await runReader(args, signal);
  const replay = decodeReplay(parsed, active.contentId, window);
  await assertCurrent(source);
  signal.throwIfAborted();
  if (library.get(id) !== source || active !== opened.get(id)) throw new Error('direct-stale');
  rememberReplay(key, replay);
  return replay;
}

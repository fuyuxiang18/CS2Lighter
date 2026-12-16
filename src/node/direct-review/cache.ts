import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { deflateRaw, inflateRaw } from 'node:zlib';
import { getAppFolderPath } from 'csdm/node/filesystem/get-app-folder-path';
import type { DirectReplay } from 'csdm/common/types/direct-review';
import { decodeSummary, type SummaryRecord } from './data';

const compress = promisify(deflateRaw);
const decompress = promisify(inflateRaw);
export const cacheLimit = 32 * 1024 ** 2;
const maxRecord = 3 * 1024 ** 2;
const ownedFile = /^[0-9a-f]{64}\.summary(?:\.[0-9a-f-]{36}\.tmp)?$/;
const memoryLimit = 8 * 1024 ** 2;
const replays = new Map<string, Buffer>();
let memoryBytes = 0;

// Only serialized frame bytes enter this bounded, process-local LRU. Returning a fresh object
// also keeps callers from mutating a cached round. Never save replay data on disk.
export function cachedReplay(key: string): DirectReplay | undefined {
  const bytes = replays.get(key);
  if (!bytes) return;
  replays.delete(key);
  replays.set(key, bytes);
  return JSON.parse(bytes.toString('utf8'));
}

export function rememberReplay(key: string, replay: DirectReplay) {
  const bytes = Buffer.from(JSON.stringify(replay));
  if (bytes.length > memoryLimit) return;
  memoryBytes -= replays.get(key)?.length ?? 0;
  replays.delete(key);
  for (const [old, value] of replays) {
    if (memoryBytes + bytes.length <= memoryLimit) break;
    replays.delete(old);
    memoryBytes -= value.length;
  }
  replays.set(key, bytes);
  memoryBytes += bytes.length;
}

function directory() {
  return path.join(getAppFolderPath(), 'direct-review');
}

async function localDirectory() {
  const root = directory();
  const dir = await fs.lstat(root, { bigint: true });
  if (!dir.isDirectory() || dir.isSymbolicLink()) throw new Error('direct-cache');
  return { root, stamp: [root, dir.dev, dir.ino, dir.mtimeNs, dir.ctimeNs].join(':') };
}

function missing(error: unknown) {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT';
}

type Entry = { path: string; size: number; mtime: number };
type Inventory = { stamp: string; bytes: number; files: Map<string, Entry> };
let index: Inventory | undefined;

// Rebuild on explicit scans, clears and external additions/removals. A batch of
// reads must not stat every summary in the profile once for every opened file.
async function inventory(refresh = false, signal?: AbortSignal) {
  const { root, stamp } = await localDirectory();
  if (!refresh && index?.stamp === stamp) return index;
  const files = new Map<string, Entry>();
  let bytes = 0;
  const entries = await fs.readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    signal?.throwIfAborted();
    if (!entry.isFile() || !ownedFile.test(entry.name)) continue;
    const file = path.join(root, entry.name);
    const info = await fs.lstat(file);
    if (!info.isFile()) continue;
    bytes += info.size;
    files.set(entry.name, { path: file, size: info.size, mtime: info.mtimeMs });
  }
  index = { stamp, bytes, files };
  return index;
}

export async function cacheUsage(signal: AbortSignal) {
  try {
    const { bytes, files } = await inventory(true, signal);
    return { bytes, names: new Set(files.keys()) };
  } catch {
    index = undefined;
    signal.throwIfAborted();
    // A missing or read-only cache must not prevent opening a recording.
    return { bytes: 0, names: new Set<string>() };
  }
}

export async function cacheBytes(signal: AbortSignal) {
  try {
    return (await inventory(false, signal)).bytes;
  } catch {
    index = undefined;
    signal.throwIfAborted();
    return 0;
  }
}

function digest(bytes: Buffer) {
  return createHash('sha256').update(bytes).digest();
}

export async function loadSummary(
  id: string,
  fingerprint: string,
  signal: AbortSignal,
): Promise<SummaryRecord | undefined> {
  try {
    const name = id + '.summary';
    const file = path.join((await localDirectory()).root, name);
    const info = await fs.lstat(file);
    const previous = index?.files.get(name);
    if (previous?.size !== info.size) index = undefined;
    if (!info.isFile() || info.nlink !== 1 || info.size <= 32 || info.size > maxRecord) return;
    const record = await fs.readFile(file, { signal });
    const compressed = record.subarray(32);
    if (!digest(compressed).equals(record.subarray(0, 32))) return;
    const raw = await decompress(compressed, { maxOutputLength: maxRecord });
    const value = JSON.parse(raw.toString('utf8'));
    if (value.id !== id || value.fingerprint !== fingerprint) return;
    const summary = decodeSummary(value.data);
    const now = new Date();
    await fs.utimes(file, now, now).catch(() => undefined);
    if (previous) previous.mtime = now.getTime();
    return summary;
  } catch {
    signal.throwIfAborted();
    if (index?.files.has(id + '.summary')) index = undefined;
    return;
  }
}

// Called from the single foreground request. Reserve space before writing so that even
// temporary records count towards the cap. A failed cache write never breaks a review.
export async function storeSummary(id: string, fingerprint: string, record: SummaryRecord, signal: AbortSignal) {
  const root = directory();
  const name = id + '.summary';
  const temp = path.join(root, name + '.' + randomUUID() + '.tmp');
  try {
    signal.throwIfAborted();
    const data = { contentId: record.contentId, ...record.summary };
    const compressed = await compress(JSON.stringify({ id, fingerprint, data }));
    const bytes = Buffer.concat([digest(compressed), compressed]);
    signal.throwIfAborted();
    if (bytes.length > maxRecord) return;
    await fs.mkdir(root, { recursive: true });
    let state = await inventory(false, signal);
    signal.throwIfAborted();
    if (state.bytes + bytes.length > cacheLimit) {
      state = await inventory(true, signal);
      const stale = [...state.files.entries()].sort((a, b) => a[1].mtime - b[1].mtime);
      for (const [key, entry] of stale) {
        if (state.bytes + bytes.length <= cacheLimit) break;
        signal.throwIfAborted();
        await fs.unlink(entry.path);
        state.files.delete(key);
        state.bytes -= entry.size;
      }
    }
    try {
      await fs.writeFile(temp, bytes, { flag: 'wx', signal });
      signal.throwIfAborted();
      const target = path.join(root, name);
      await fs.rename(temp, target);
      state.bytes += bytes.length - (state.files.get(name)?.size ?? 0);
      state.files.set(name, { path: target, size: bytes.length, mtime: Date.now() });
      state.stamp = (await localDirectory()).stamp;
    } finally {
      await fs.rm(temp, { force: true });
    }
  } catch {
    index = undefined;
    signal.throwIfAborted();
  }
}

export function dropReplays() {
  index = undefined;
  replays.clear();
  memoryBytes = 0;
}

export async function clearDirectCache() {
  dropReplays();
  try {
    const { files } = await inventory(true);
    for (const file of files.values()) await fs.unlink(file.path);
  } catch (error) {
    if (!missing(error)) throw new Error('direct-cache');
  } finally {
    index = undefined;
  }
}

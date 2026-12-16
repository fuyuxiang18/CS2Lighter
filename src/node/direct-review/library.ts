import { createHash } from 'node:crypto';
import { createReadStream, type BigIntStats } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { DirectFile, DirectFolder } from 'csdm/common/types/direct-review';
import { normalizeDemoPath } from 'csdm/common/normalize-demo-path';
import { decodeEntries } from './data';
import { runReader } from './parser';

const fileLimit = 20_000;
const maxDemoBytes = 2 * 1024 ** 3;
const maxZipBytes = 8 * 1024 ** 3;
// Bump when the direct parser's summary semantics change. Independent of the app version.
const summaryVersion = 1;

export type DirectSource = { file: DirectFile; stamp: string };

function stamp(info: BigIntStats) {
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':');
}

// The scanner only records canonical paths reached without following nested links.
// Check again on use: even a parent directory may have been replaced by a junction.
async function canonical(file: string) {
  return normalizeDemoPath(await fs.realpath(file)) === normalizeDemoPath(file);
}

// Windows TEMP and older folder pickers may supply an 8.3 alias (e.g. RUNNER~1).
// Expand it once at the root. A junction can have a short name too, so prove that
// every differing component names the same directory before accepting the path.
async function resolveRoot(folder: string) {
  const original = path.resolve(folder);
  const resolved = await fs.realpath(original);
  let left = original;
  let right = resolved;
  while (normalizeDemoPath(left) !== normalizeDemoPath(right)) {
    if (process.platform !== 'win32' || path.dirname(left) === left || path.dirname(right) === right) return;
    const [a, b] = await Promise.all([fs.lstat(left, { bigint: true }), fs.lstat(right, { bigint: true })]);
    if (
      !a.isDirectory() ||
      !b.isDirectory() ||
      a.isSymbolicLink() ||
      b.isSymbolicLink() ||
      a.ino === 0n ||
      a.dev !== b.dev ||
      a.ino !== b.ino
    )
      return;
    left = path.dirname(left);
    right = path.dirname(right);
  }
  return resolved;
}

export async function assertCurrent(source: DirectSource) {
  const file = source.file.path;
  try {
    const info = await fs.lstat(file, { bigint: true });
    if (info.isFile() && stamp(info) === source.stamp && (await canonical(file))) return;
  } catch {
    // Removed, moved or no longer accessible.
  }
  throw new Error('direct-stale');
}

// Hash only the requested file. For a ZIP this authenticates its compressed bytes,
// including its directory, without ever inflating an entry on a cache hit.
export async function fingerprint(source: DirectSource, signal: AbortSignal) {
  signal.throwIfAborted();
  const hash = createHash('sha256');
  try {
    const input = createReadStream(source.file.path, { signal, highWaterMark: 1024 ** 2 });
    for await (const chunk of input) hash.update(chunk);
    signal.throwIfAborted();
    await assertCurrent(source);
    return hash.digest('hex');
  } catch {
    signal.throwIfAborted();
    throw new Error('direct-stale');
  }
}

export async function discover(folders: DirectFolder[], known: Set<string>, signal: AbortSignal) {
  const sources = new Map<string, DirectSource>();
  const issues = new Set<string>();
  const found = new Map<string, string>();
  const visited = new Map<string, boolean>();

  for (const folder of folders) {
    signal.throwIfAborted();
    if (!path.isAbsolute(folder.path)) {
      issues.add(folder.path);
      continue;
    }
    const root = await resolveRoot(folder.path).catch(() => undefined);
    signal.throwIfAborted();
    if (!root) {
      issues.add(folder.path);
      continue;
    }
    const queue = [root];
    while (queue.length) {
      signal.throwIfAborted();
      const current = queue.pop();
      if (!current) break;
      const key = normalizeDemoPath(current);
      if (visited.get(key) || (visited.has(key) && !folder.includeSubFolders)) continue;
      if (visited.size >= fileLimit) throw new Error('direct-limit');
      visited.set(key, folder.includeSubFolders);
      try {
        if (!(await canonical(current))) {
          issues.add(current);
          continue;
        }
        for await (const entry of await fs.opendir(current)) {
          signal.throwIfAborted();
          const location = path.join(current, entry.name);
          if (entry.isDirectory() && folder.includeSubFolders) queue.push(location);
          if (entry.isFile() && /\.(?:zip|dem)$/i.test(entry.name)) found.set(normalizeDemoPath(location), location);
          if (found.size > fileLimit || queue.length > fileLimit) throw new Error('direct-limit');
        }
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof Error && error.message === 'direct-limit') throw error;
        issues.add(current);
      }
    }
  }

  // ZIP listing reads the central directory only. Limit simultaneous native processes
  // and let every child release its file handles before reporting cancellation.
  const paths = found.values();
  async function inspect() {
    for (const location of paths) {
      signal.throwIfAborted();
      try {
        const meta = await fs.lstat(location, { bigint: true });
        const zip = /\.zip$/i.test(location);
        if (
          !meta.isFile() ||
          meta.size <= 0 ||
          meta.size > (zip ? maxZipBytes : maxDemoBytes) ||
          !(await canonical(location))
        ) {
          issues.add(location);
          continue;
        }
        const entries = zip
          ? decodeEntries(await runReader(['-list', '-input', location], signal))
          : [{ name: undefined, size: Number(meta.size) }];
        if (zip && stamp(await fs.lstat(location, { bigint: true })) !== stamp(meta)) throw new Error('direct-stale');
        for (const { name, size } of entries) {
          const id = createHash('sha256')
            .update(JSON.stringify([summaryVersion, normalizeDemoPath(location), stamp(meta), name]))
            .digest('hex');
          const file: DirectFile = {
            id,
            path: location,
            ...(name ? { entry: name } : {}),
            size,
            modified: Number(meta.mtimeMs),
            cached: known.has(id + '.summary'),
          };
          sources.set(id, { file, stamp: stamp(meta) });
        }
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof Error && error.message === 'direct-unavailable') throw error;
        issues.add(location);
      }
      if (sources.size > fileLimit) throw new Error('direct-limit');
    }
  }
  const checks = await Promise.allSettled([inspect(), inspect(), inspect()]);
  signal.throwIfAborted();
  for (const check of checks) if (check.status === 'rejected') throw check.reason;
  return { sources, issues: [...issues].sort() };
}

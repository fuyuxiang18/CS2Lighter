import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';

const mocks = vi.hoisted(() => ({ app: '', read: vi.fn() }));
vi.mock('csdm/node/filesystem/get-app-folder-path', () => ({ getAppFolderPath: () => mocks.app }));
vi.mock('./parser', () => ({ runReader: mocks.read }));

const { scanDirectLibrary, readDirectSummary, readDirectReplay, clearDirectCache, releaseDirectLibrary } =
  await import('./service');
const { cacheLimit } = await import('./cache');

const signal = new AbortController().signal;
const demoBytes = Buffer.from('test recording');
const contentId = createHash('sha256').update(demoBytes).digest('hex');
const payload = {
  contentId,
  mapName: 'de_test',
  tickRate: 64,
  players: [
    { id: '1', name: 'Tester' },
    { id: '2', name: 'Opponent' },
  ],
  rounds: [
    {
      number: 1,
      startTick: 10,
      decisionTick: 80,
      endTick: 100,
      winner: 'CT',
      players: [
        { id: '1', side: 'CT', damage: 100 },
        { id: '2', side: 'T', damage: 0 },
      ],
      kills: [{ tick: 80, killer: '1', victim: '2', assister: '', headshot: true }],
    },
  ],
  frames: ['not part of the disk format'],
};
const replay = {
  contentId,
  number: 1,
  frames: [{ tick: 10, players: [{ id: '1', x: 1, y: 2, z: 3, hp: 100, yaw: 0 }] }],
};
let root: string, demos: string, cache: string, input: string;

async function scan(sub = false) {
  return scanDirectLibrary([{ path: demos, includeSubFolders: sub }], signal);
}

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'lighter-direct-')));
  demos = path.join(root, 'demos');
  input = path.join(demos, 'game.dem');
  mocks.app = path.join(root, 'profile');
  cache = path.join(mocks.app, 'direct-review');
  await fs.mkdir(demos);
  await fs.writeFile(input, demoBytes);
  mocks.read.mockReset();
  mocks.read.mockImplementation((args: string[]) => {
    if (args.includes('-list'))
      return {
        entries: [
          { name: 'folder/one.dem', size: 100 },
          { name: 'two.DEM', size: 200 },
        ],
      };
    return args.includes('-round') ? replay : payload;
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  releaseDirectLibrary();
  await fs.rm(root, { recursive: true, force: true });
});

describe('direct review without a database', () => {
  it('resolves the system temp alias and deduplicates it with its full directory name', async () => {
    const viaTemp = path.join(os.tmpdir(), path.basename(root), 'demos');
    const folder = { path: viaTemp, includeSubFolders: false };
    const viaAlias = await scanDirectLibrary([folder], signal);
    expect(viaAlias.issues).toEqual([]);
    expect(viaAlias.files.map(({ path }) => path)).toEqual([input]);
    const both = await scanDirectLibrary([folder, { ...folder, path: demos }], signal);
    expect(both.files).toEqual(viaAlias.files);
    expect((await readDirectSummary(both.files[0].id, signal)).contentId).toBe(contentId);
  });

  it('refuses a path through a redirected ancestor even if it looks like a short name', async () => {
    const link = path.join(root, 'SHORT~1');
    await fs.symlink(demos, link, 'junction');
    const sub = path.join(demos, 'sub');
    await fs.mkdir(sub);
    await fs.writeFile(path.join(sub, 'inner.dem'), demoBytes);
    for (const folder of [link, path.join(link, 'sub')]) {
      const found = await scanDirectLibrary([{ path: folder, includeSubFolders: true }], signal);
      expect(found.issues).toEqual([folder]);
      expect(found.files).toEqual([]);
    }
    expect(mocks.read).not.toHaveBeenCalled();
  });

  it('only restores valid summaries without ever starting a parser to fill gaps', async () => {
    const {
      files: [{ id }],
    } = await scan();
    await expect(readDirectSummary(id, signal, true)).rejects.toThrow('direct-expired');
    expect(mocks.read).not.toHaveBeenCalled();
    const first = await readDirectSummary(id, signal);
    releaseDirectLibrary();
    expect((await scan()).files[0].cached).toBe(true);
    expect(await readDirectSummary(id, signal, true)).toEqual({ ...first, cached: true });
    await fs.writeFile(path.join(cache, id + '.summary'), 'incomplete');
    await expect(readDirectSummary(id, signal, true)).rejects.toThrow('direct-expired');
    expect(mocks.read).toHaveBeenCalledTimes(1);
  });

  it('only lists ZIP directories, honors recursion and avoids overlapping roots', async () => {
    const nested = path.join(demos, 'nested');
    await fs.mkdir(nested);
    const zip = path.join(nested, 'archive.ZIP');
    await fs.writeFile(zip, 'archive');
    await fs.writeFile(path.join(demos, 'other.txt'), 'ignore');
    const flat = await scan();
    expect(flat.files).toHaveLength(1);
    expect(mocks.read).not.toHaveBeenCalled();
    const found = await scanDirectLibrary(
      [
        { path: demos, includeSubFolders: false },
        { path: nested, includeSubFolders: true },
        { path: demos, includeSubFolders: true },
      ],
      signal,
    );
    expect(found.files).toHaveLength(3);
    expect(found.cacheBytes).toBe(0);
    expect(found.files.map((f) => f.entry)).toEqual(expect.arrayContaining(['folder/one.dem', 'two.DEM', undefined]));
    expect(mocks.read).toHaveBeenCalledExactlyOnceWith(['-list', '-input', zip], signal);
    expect(await fs.readdir(root)).toEqual(['demos']);
    const member = found.files.find((f) => f.entry === 'folder/one.dem');
    expect(member?.size).toBe(100);
    const zipped = await readDirectSummary(member!.id, signal);
    expect(mocks.read).toHaveBeenLastCalledWith(['-input', zip, '-entry', 'folder/one.dem'], signal);
    const raw = await readDirectSummary(flat.files[0].id, signal);
    expect(zipped.contentId).toBe(raw.contentId);
    expect(raw.cacheBytes).toBeGreaterThan(zipped.cacheBytes);
    expect(await fs.readdir(nested)).toEqual(['archive.ZIP']);
  });
  it('persists only validated, compressed summaries and reuses verified cache records across sessions', async () => {
    const item = (await scan()).files[0];
    const first = await readDirectSummary(item.id, signal);
    expect(first.cached).toBe(false);
    expect(first.summary).not.toHaveProperty('frames');
    const name = item.id + '.summary';
    const saved = await fs.readFile(path.join(cache, name));
    expect(saved.length).toBe(first.cacheBytes);
    expect(inflateRawSync(saved.subarray(32)).toString()).not.toContain('frames');
    releaseDirectLibrary();
    await expect(readDirectSummary(item.id, signal)).rejects.toThrow('direct-stale');
    const fresh = await scan();
    expect(fresh.files[0]).toMatchObject({ cached: true, id: item.id });
    expect(await readDirectSummary(item.id, signal)).toEqual({ ...first, cached: true });
    expect(mocks.read).toHaveBeenCalledTimes(1);
    saved[saved.length - 1] ^= 1;
    await fs.writeFile(path.join(cache, name), saved);
    expect((await readDirectSummary(item.id, signal)).cached).toBe(false);
    expect(mocks.read).toHaveBeenCalledTimes(2);
    expect(await fs.readdir(cache)).toEqual([name]);
  });
  it('requires a live summary and its matching tick window and content hash before serving frames', async () => {
    const { id } = (await scan()).files[0];
    await expect(readDirectReplay(id, 1, signal)).rejects.toThrow('direct-stale');
    const summary = await readDirectSummary(id, signal);
    await expect(readDirectReplay(id, 9, signal)).rejects.toThrow('direct-invalid');
    mocks.read.mockResolvedValueOnce({ ...replay, contentId: '0'.repeat(64) });
    await expect(readDirectReplay(id, 1, signal)).rejects.toThrow('direct-stale');
    mocks.read.mockResolvedValueOnce({ ...replay, frames: [{ tick: 102, players: [] }] });
    await expect(readDirectReplay(id, 1, signal)).rejects.toThrow('direct-invalid');
    const result = await readDirectReplay(id, 1, signal);
    expect(mocks.read).toHaveBeenLastCalledWith(
      ['-input', input, '-round', '1', '-start-tick', '10', '-end-tick', '100'],
      signal,
    );
    result.frames.length = 0;
    expect((await readDirectReplay(id, 1, signal)).frames).toEqual(replay.frames);
    expect(mocks.read).toHaveBeenCalledTimes(4);
    expect((await scan()).cacheBytes).toBe(summary.cacheBytes);
    await fs.writeFile(path.join(cache, 'personal.txt'), 'keep');
    await clearDirectCache();
    expect(await fs.readdir(cache)).toEqual(['personal.txt']);
    expect((await scan()).cacheBytes).toBe(0);
    await readDirectReplay(id, 1, signal);
    expect(mocks.read).toHaveBeenCalledTimes(5);
  });
  it('rejects files and ZIP entries outside the latest scan, including redirected folders', async () => {
    const outside = path.join(root, 'outside');
    await fs.mkdir(outside);
    await fs.writeFile(path.join(outside, 'unrelated.dem'), demoBytes);
    await fs.symlink(outside, path.join(demos, 'redirect'), 'junction');
    const hostile = path.join(demos, 'bad.zip');
    await fs.writeFile(hostile, 'x');
    mocks.read.mockResolvedValueOnce({ entries: [{ name: '../unrelated.dem', size: 1 }] });
    const found = await scan(true);
    expect(found.files).toHaveLength(1);
    expect(found.issues).toEqual([hostile]);
    const { id } = found.files[0];
    await expect(readDirectSummary(input, signal)).rejects.toThrow('direct-stale');
    await scanDirectLibrary([], signal);
    await expect(readDirectSummary(id, signal)).rejects.toThrow('direct-stale');
    await scan();
    await fs.writeFile(input, 'changed');
    await expect(readDirectSummary(id, signal)).rejects.toThrow('direct-stale');
  });
  it('rehashes bytes even when the filesystem reports identical size, mtime and ctime', async () => {
    const { id } = (await scan()).files[0];
    const original = await fs.lstat(input, { bigint: true });
    await readDirectSummary(id, signal);
    await readDirectReplay(id, 1, signal);
    const different = Buffer.from(demoBytes);
    different[0] ^= 1;
    await fs.writeFile(input, different);
    const stat = fs.lstat.bind(fs);
    vi.spyOn(fs, 'lstat').mockImplementation((async (file, options) =>
      file === input ? original : stat(file, options)) as typeof fs.lstat);
    await expect(readDirectReplay(id, 1, signal)).rejects.toThrow('direct-stale');
    await expect(readDirectSummary(id, signal)).rejects.toThrow('direct-stale');
    expect(mocks.read).toHaveBeenCalledTimes(3);
  });
  it('never trusts a stale or malformed native response or writes data after cancellation', async () => {
    const { id } = (await scan()).files[0];
    mocks.read.mockResolvedValueOnce({ ...payload, rounds: [{ ...payload.rounds[0], decisionTick: 999 }] });
    await expect(readDirectSummary(id, signal)).rejects.toThrow('direct-invalid');
    const controller = new AbortController();
    mocks.read.mockImplementationOnce(() => {
      controller.abort(new Error('cancelled'));
      return payload;
    });
    await expect(readDirectSummary(id, controller.signal)).rejects.toThrow('cancelled');
    await expect(scanDirectLibrary([], controller.signal)).rejects.toThrow('cancelled');
    await expect(readDirectSummary(id, signal)).rejects.toThrow('direct-stale');
    expect(await fs.readdir(root)).toEqual(['demos']);
  });
  it('reuses disk accounting across repeated opens and observes removed records', async () => {
    await fs.writeFile(path.join(demos, 'other.dem'), demoBytes);
    const { files } = await scan();
    const first = await readDirectSummary(files[0].id, signal);
    const second = await readDirectSummary(files[1].id, signal);
    expect(second.cacheBytes).toBeGreaterThan(first.cacheBytes);
    const inventory = vi.spyOn(fs, 'readdir');
    const hit = await readDirectSummary(files[0].id, signal);
    expect(hit.cached).toBe(true);
    expect(hit.cacheBytes).toBe(second.cacheBytes);
    expect(inventory).not.toHaveBeenCalled();
    await fs.unlink(path.join(cache, files[1].id + '.summary'));
    // Make the external deletion visible even on filesystems with coarse directory timestamps.
    await fs.utimes(cache, 1, 1);
    expect((await readDirectSummary(files[0].id, signal)).cacheBytes).toBe(first.cacheBytes);
    expect((await scan()).files.filter((file) => file.cached)).toHaveLength(1);
  });
  it('evicts the least-recent record before exceeding the disk allowance', async () => {
    await fs.mkdir(cache, { recursive: true });
    const large = path.join(cache, 'f'.repeat(64) + '.summary');
    const newer = path.join(cache, 'e'.repeat(64) + '.summary');
    await fs.writeFile(large, 'old');
    await fs.truncate(large, cacheLimit - 3);
    await fs.utimes(large, 1, 1);
    await fs.writeFile(newer, 'new');
    const view = await scan();
    expect(view.cacheBytes).toBe(view.cacheLimit);
    const result = await readDirectSummary(view.files[0].id, signal);
    expect(result.cacheBytes).toBeLessThan(view.cacheLimit);
    expect(await fs.readdir(cache)).toContain(path.basename(newer));
    expect(await fs.readdir(cache)).not.toContain(path.basename(large));
  });
  it('does not follow a cache-directory junction to read, write or delete other files', async () => {
    await fs.mkdir(mocks.app);
    await fs.symlink(demos, cache, 'junction');
    const item = (await scan()).files[0];
    const destination = path.join(demos, item.id + '.summary');
    await fs.writeFile(destination, 'unrelated');
    const result = await readDirectSummary(item.id, signal);
    expect(result.cacheBytes).toBe(0);
    await expect(clearDirectCache()).rejects.toThrow('direct-cache');
    expect(await fs.readFile(destination, 'utf8')).toBe('unrelated');
  });
});

import { createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, readFile, readdir, rm, writeFile, mkdir } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { createHabitsAccumulator } from '../database/habits/aggregate-habits';
import { DemoSource } from 'csdm/common/types/counter-strike';
import type { DemoDataCache } from 'csdm/common/types/demo-data-cache';
import { DEMO_CACHE_SCHEMA_VERSION, readCacheFile, writeCacheFile, deleteCacheFile } from './cache-storage';

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), 'cs2-cache-test-'));
});
afterEach(async () => {
  if (path.dirname(folder) !== path.resolve(os.tmpdir()) || !path.basename(folder).startsWith('cs2-cache-test-'))
    throw new Error('Invalid test cleanup path');
  await rm(folder, { recursive: true, force: true });
});
function cache(): DemoDataCache {
  return {
    format: 'cs2-parser-demo-data',
    schemaVersion: DEMO_CACHE_SCHEMA_VERSION,
    checksum: 'abcd',
    revision: 'revision',
    generatedAt: '2026-01-01',
    match: {
      checksum: 'abcd',
      demoPath: 'D:\\demo\\测试.dem',
      date: '2026-01-01',
      analyzeDate: '2026-01-02',
      mapName: 'de_mirage',
      buildNumber: 1,
      gameMode: 'competitive',
      source: DemoSource.PerfectWorld,
      tickrate: 64,
      singleLevelMap: true,
    },
    habitsBySteamId: {},
    metrics: [],
  };
}

function populatedCache(): DemoDataCache {
  const heatmap = createHabitsAccumulator('one', undefined, ['测试']).summary;
  return {
    ...cache(),
    metrics: ['one', 'two'].map((steamId) => ({
      steamId,
      checksum: 'abcd',
      rounds: [],
    })) as unknown as DemoDataCache['metrics'],
    habitsBySteamId: { one: { all: heatmap, t: heatmap, ct: heatmap } },
  };
}

describe('versioned atomic demo files', () => {
  it('shares a validated immutable-on-disk result across repeated readers, invalidating it after replacement or deletion', async () => {
    await writeCacheFile(folder, cache());
    const [first, second] = await Promise.all([readCacheFile(folder, 'abcd'), readCacheFile(folder, 'abcd')]);
    expect(first).toBe(second);
    expect(await readCacheFile(folder, 'abcd')).toBe(first);
    await writeCacheFile(folder, { ...cache(), revision: 'replacement' });
    const replacement = await readCacheFile(folder, 'abcd');
    expect(replacement).not.toBe(first);
    expect(replacement?.revision).toBe('replacement');
    await rm(path.join(folder, 'abcd.json'));
    expect(await readCacheFile(folder, 'abcd')).toBeUndefined();
  });
  it('round-trips a Unicode path and atomically replaces one per-demo file', async () => {
    await writeCacheFile(folder, cache());
    expect(await readCacheFile(folder, 'abcd')).toMatchObject(cache());
    await writeCacheFile(folder, { ...cache(), revision: 'new-revision' });
    expect((await readCacheFile(folder, 'abcd'))?.revision).toBe('new-revision');
    expect(await readdir(folder)).toEqual(['abcd.json']);
    await deleteCacheFile(folder, 'abcd');
    expect(await readCacheFile(folder, 'abcd')).toBeUndefined();
  });
  it('rejects truncated files, old schema versions and changed payloads', async () => {
    const file = path.join(folder, 'abcd.json');
    await writeFile(file, '{');
    expect(await readCacheFile(folder, 'abcd')).toBeUndefined();
    await writeCacheFile(folder, { ...cache(), schemaVersion: 0 });
    expect(await readCacheFile(folder, 'abcd')).toBeUndefined();
    await writeCacheFile(folder, cache());
    const value = JSON.parse(await readFile(file, 'utf8'));
    delete value.index;
    await writeFile(file, JSON.stringify(value));
    expect(await readCacheFile(folder, 'abcd')).toBeUndefined();
    await writeCacheFile(folder, cache());
    const changed = JSON.parse(await readFile(file, 'utf8'));
    changed.index.revision = 'changed';
    await writeFile(file, JSON.stringify(changed));
    expect(await readCacheFile(folder, 'abcd')).toBeUndefined();
  });
  it('validates the old full-file digest and projects it before upgrading to indexed sections', async () => {
    const file = path.join(folder, 'abcd.json');
    const value = populatedCache();
    const contentHash = createHash('sha256').update(JSON.stringify(value)).digest('hex');
    const original = JSON.stringify({ ...value, contentHash });
    await writeFile(file, original);
    for (const upgraded of [false, true]) {
      if (upgraded) await writeCacheFile(folder, value);
      const full = await readCacheFile(folder, 'abcd');
      expect(full).toMatchObject(value);
      const player = await readCacheFile(folder, 'abcd', { section: 'metrics', steamId: 'two' });
      expect(player?.metrics).toEqual([value.metrics[1]]);
      expect(player?.habitsBySteamId).toEqual({});
      const heatmap = await readCacheFile(folder, 'abcd', { section: 'habits', steamId: 'one' });
      expect(heatmap?.metrics).toEqual([]);
      expect(heatmap?.habitsBySteamId).toEqual(value.habitsBySteamId);
      expect((await readCacheFile(folder, 'abcd', { section: 'metrics', steamId: 'missing' }))?.metrics).toEqual([]);
      if (!upgraded) expect(await readFile(file, 'utf8')).toBe(original);
    }
    await writeFile(file, original.replace('revision', 'bad-key'));
    expect(await readCacheFile(folder, 'abcd')).toBeUndefined();
  });

  it('detects a changed section on access without loading unrelated payloads, and rejects a missing trailer', async () => {
    const file = path.join(folder, 'abcd.json');
    const value = populatedCache();
    await writeCacheFile(folder, value);
    const bytes = await readFile(file);
    const start = bytes.indexOf('"data":"') + 8;
    expect(start).toBeGreaterThan(8);
    bytes[start] = bytes[start] === 65 ? 66 : 65;
    await writeFile(file, bytes);
    expect((await readCacheFile(folder, 'abcd', { section: 'metrics', steamId: 'two' }))?.metrics).toEqual([
      value.metrics[1],
    ]);
    expect(await readCacheFile(folder, 'abcd', { section: 'metrics', steamId: 'one' })).toBeUndefined();
    expect(await readCacheFile(folder, 'abcd')).toBeUndefined();
    await writeFile(file, bytes.subarray(0, -2));
    expect(await readCacheFile(folder, 'abcd', { section: 'metrics', steamId: 'two' })).toBeUndefined();
  });

  it('cleans temporary writes after a failed rename and rejects traversal', async () => {
    await mkdir(path.join(folder, 'abcd.json'));
    await expect(writeCacheFile(folder, cache())).rejects.toThrow();
    expect(await readdir(folder)).toEqual(['abcd.json']);
    await expect(readCacheFile(folder, '../outside')).rejects.toThrow('Invalid');
    await expect(deleteCacheFile(folder, '../outside')).rejects.toThrow('Invalid');
  });
});

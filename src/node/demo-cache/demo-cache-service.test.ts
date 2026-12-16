import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { ImportProgressTracker } from 'csdm/server/import-progress-tracker';
import { TeamNumber } from 'csdm/common/types/counter-strike';

const mocks = vi.hoisted(() => ({
  descriptor: vi.fn(),
  read: vi.fn(),
  write: vi.fn(),
  remove: vi.fn(),
  habits: vi.fn(),
  metrics: vi.fn(),
  generation: 0,
  importActive: false,
}));
vi.stubGlobal('logger', { log: vi.fn(), error: vi.fn() });
vi.mock('./cache-directory', () => ({
  getDemoCacheDirectory: () =>
    Promise.resolve({ path: '/qa/demodata', preferredPath: '/qa/demodata', isFallback: false }),
}));
vi.mock('./demo-cache-descriptor', () => ({ getDemoCacheDescriptor: mocks.descriptor }));
vi.mock('./cache-storage', () => ({
  DEMO_CACHE_SCHEMA_VERSION: 1,
  readCacheFile: mocks.read,
  writeCacheFile: mocks.write,
  deleteCacheFile: mocks.remove,
}));
vi.mock('./build-demo-habits', () => ({ buildDemoHabits: mocks.habits }));
vi.mock('csdm/node/database/personal-stats/compute-personal-match-stats', () => ({
  computePersonalMatchStats: mocks.metrics,
}));
vi.mock('./invalidate-demo-cache', () => ({ getDemoCacheGeneration: () => mocks.generation }));
vi.mock('csdm/node/database/matches/match-import-state', async (importOriginal) => ({
  ...(await importOriginal<typeof import('csdm/node/database/matches/match-import-state')>()),
  isMatchImportActive: (checksum: string) => checksum === 'aa' && mocks.importActive,
}));

let service: typeof import('./demo-cache-service');
let progress: ImportProgressTracker;
beforeEach(async () => {
  vi.resetModules();
  vi.resetAllMocks();
  mocks.generation = 0;
  mocks.importActive = false;
  mocks.descriptor.mockImplementation((checksum: string) =>
    Promise.resolve({ match: { checksum, demoPath: `/${checksum}.dem` }, revision: 'revision-1' }),
  );
  mocks.habits.mockResolvedValue({});
  mocks.metrics.mockResolvedValue([]);
  mocks.read.mockResolvedValue(undefined);
  progress = new ImportProgressTracker();
  const { setDemoCacheProgressListener } = await import('./demo-cache-progress');
  setDemoCacheProgressListener({
    begin: () => progress.beginDiscovery(),
    end: () => progress.finishDiscovery(),
    directory: (value) => progress.setCacheDirectory(value),
    update: (file, status, details) => progress.update(file, status, details),
  });
  service = await import('./demo-cache-service');
});

describe('durable per-demo cache service', () => {
  it('only reprojects players with proven participation changes and stores the verified revision', async () => {
    const one = { steamId: 'one', checksum: 'aa', rounds: [{ side: TeamNumber.CT }] };
    const two = { steamId: 'two', checksum: 'aa', rounds: [{ side: TeamNumber.T }] };
    const three = { steamId: 'three', checksum: 'aa', rounds: [{ side: TeamNumber.T }] };
    const ct = { all: { roundCount: 1 }, ct: { roundCount: 1 }, t: { roundCount: 0 } };
    const t = { all: { roundCount: 1 }, ct: { roundCount: 0 }, t: { roundCount: 1 } };
    mocks.read.mockResolvedValue({
      checksum: 'aa',
      revision: 'revision-1',
      calculations: { habits: 1, metrics: 3 },
      habitsBySteamId: { one: ct, two: ct, three: { all: { roundCount: 0 } } },
      metrics: [],
    });
    mocks.metrics.mockResolvedValue([one, two, three]);
    mocks.habits.mockResolvedValue({ two: t, three: t });
    const fresh = await service.ensureDemoCache('aa');
    expect(mocks.habits).toHaveBeenCalledWith(expect.objectContaining({ checksum: 'aa' }), expect.any(AbortSignal), [
      two,
      three,
    ]);
    expect(fresh.habitsBySteamId).toEqual({ one: ct, two: t, three: t });
    expect(fresh.calculations).toEqual({ habits: 2, metrics: 4 });
    mocks.read.mockResolvedValue(fresh);
    await service.ensureDemoCache('aa');
    expect(mocks.metrics).toHaveBeenCalledOnce();
    expect(mocks.habits).toHaveBeenCalledOnce();
    expect(mocks.write).toHaveBeenCalledOnce();
  });

  it('keeps a failed metric update retryable after reading an unaffected heatmap', async () => {
    mocks.read.mockResolvedValue({
      checksum: 'aa',
      revision: 'revision-1',
      calculations: { habits: 2, metrics: 3 },
      habitsBySteamId: { one: { all: { steamId: 'one' } } },
      metrics: [],
    });
    mocks.metrics.mockRejectedValueOnce(new Error('connection dropped'));
    await expect(service.loadPlayerMetrics(['aa'], 'one')).rejects.toThrow('connection dropped');
    const receiver = vi.fn();
    await service.forEachPlayerHabits(['aa'], 'one', receiver);
    expect(receiver).toHaveBeenCalledOnce();
    expect(service.getDemoCacheFailures().get('/aa.dem')?.message).toBe('connection dropped');
    await service.retryFailedDemoCaches();
    expect(mocks.metrics).toHaveBeenCalledTimes(2);
    expect(mocks.write).toHaveBeenCalledOnce();
    expect(service.getDemoCacheFailures().size).toBe(0);
  });

  it('counts missing files before processing the first startup page, including concurrent repairs', async () => {
    const ids = Array.from({ length: 30 }, (_, i) => (i + 100).toString(16));
    mocks.read.mockResolvedValueOnce({
      checksum: ids[0],
      revision: 'revision-1',
      calculations: { habits: 2, metrics: 4 },
    });
    const totals: number[] = [];
    await service.loadDemoCaches(
      [...ids, ids[0]],
      () => {
        totals.push(progress.snapshot().total);
      },
      { discardResults: true, missingAtStartup: true },
    );
    expect(totals).toEqual(ids.map(() => ids.length));
    expect(mocks.metrics).toHaveBeenCalledTimes(ids.length - 1);
    expect(progress.snapshot()).toMatchObject({ total: ids.length, completed: ids.length, isBlocking: false });
  });
  it('upgrades a pre-revision JSON cache once from saved events, retaining the existing spatial data', async () => {
    const habitsBySteamId = { old: { all: { steamId: 'old' } } };
    const player = { checksum: 'aa', steamId: 'one', rounds: [] };
    mocks.read.mockResolvedValue({ checksum: 'aa', revision: 'revision-1', habitsBySteamId, metrics: [] });
    mocks.metrics.mockResolvedValue([player]);
    expect(await service.loadPlayerMetrics(['aa', 'aa'], 'one')).toEqual([player]);
    expect(mocks.habits).not.toHaveBeenCalled();
    expect(mocks.metrics).toHaveBeenCalledOnce();
    expect(mocks.write).toHaveBeenCalledWith(
      '/qa/demodata',
      expect.objectContaining({
        calculations: { habits: 2, metrics: 4 },
        habitsBySteamId,
        metrics: [player],
      }),
      0,
    );
  });

  it('requests just one player and ignores a player belonging to another match', async () => {
    const player = { checksum: 'aa', steamId: 'one', rounds: [] };
    mocks.read.mockImplementation((_directory, checksum) =>
      Promise.resolve({
        checksum,
        revision: 'revision-1',
        calculations: { habits: 2, metrics: 4 },
        metrics: [{ ...player, steamId: 'two' }, player],
      }),
    );
    expect(await service.loadPlayerMetrics(['aa', 'bb', 'aa'], 'one')).toEqual([player]);
    expect(mocks.read).toHaveBeenCalledTimes(2);
    expect(mocks.read).toHaveBeenCalledWith('/qa/demodata', 'aa', { section: 'metrics', steamId: 'one' });
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it('streams a large heatmap selection in order and does not recalculate unrelated old combat scores', async () => {
    const ids = Array.from({ length: 47 }, (_, i) => (i + 100).toString(16));
    const seen: string[] = [];
    mocks.read.mockImplementation((_directory, checksum) =>
      Promise.resolve({
        checksum,
        revision: 'revision-1',
        calculations: { habits: 2, metrics: 1 },
        habitsBySteamId: { one: { all: { steamId: 'one' } } },
      }),
    );
    await service.forEachPlayerHabits(ids, 'one', (checksum, player) => {
      expect(player.all.steamId).toBe('one');
      if (seen.length === 0) expect(mocks.read.mock.calls.length).toBeLessThan(ids.length);
      seen.push(checksum);
    });
    expect(seen).toEqual(ids);
    expect(mocks.metrics).not.toHaveBeenCalled();
    expect(mocks.habits).not.toHaveBeenCalled();
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it('recomputes only changed metrics and preserves saved spatial habits', async () => {
    const habitsBySteamId = { preserved: true };
    mocks.read.mockResolvedValue({
      revision: 'revision-1',
      checksum: 'aa',
      habitsBySteamId,
      metrics: [],
      calculations: { habits: 1, metrics: 2 },
    });
    const result = await service.ensureDemoCache('aa');
    expect(mocks.habits).not.toHaveBeenCalled();
    expect(mocks.metrics).toHaveBeenCalledTimes(1);
    expect(result.habitsBySteamId).toBe(habitsBySteamId);
    expect(result.calculations).toEqual({ habits: 2, metrics: 4 });
  });

  it('recomputes only changed habits and preserves saved combat statistics', async () => {
    const metrics = [{ preserved: true }];
    mocks.read.mockResolvedValue({
      revision: 'revision-1',
      checksum: 'aa',
      habitsBySteamId: {},
      metrics,
      calculations: { habits: 0, metrics: 4 },
    });
    const result = await service.loadDemoCaches(['aa']);
    expect(mocks.metrics).not.toHaveBeenCalled();
    expect(mocks.habits).toHaveBeenCalledTimes(1);
    expect(result[0].metrics).toBe(metrics);
  });

  it('keeps ready matches readable while a different match header is committed but its COPY is incomplete', async () => {
    const { MatchImportIncompleteError } = await import('csdm/node/database/matches/match-import-state');
    mocks.importActive = true;
    mocks.descriptor.mockImplementation((checksum: string) =>
      checksum === 'aa'
        ? Promise.reject(new MatchImportIncompleteError('aa', '/aa.dem'))
        : Promise.resolve({ match: { checksum, demoPath: `/${checksum}.dem` }, revision: 'revision-1' }),
    );
    mocks.read.mockResolvedValue({ revision: 'revision-1', calculations: { habits: 2, metrics: 4 }, checksum: 'bb' });
    progress.update('/aa.dem', 'inserting');
    const before = progress.snapshot();
    expect(
      (await service.loadDemoCaches(['aa', 'bb'], undefined, { allowPartial: true })).map((cache) => cache.checksum),
    ).toEqual(['bb']);
    expect(mocks.habits).not.toHaveBeenCalled();
    expect(mocks.write).not.toHaveBeenCalled();
    expect(progress.snapshot()).toEqual(before);
  });
  it('does not reuse or resurrect an in-flight cache from before the final COPY commits', async () => {
    let release: (value: object) => void = () => {};
    mocks.habits.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const earlier = service.ensureDemoCache('aa');
    const rejected = expect(earlier).rejects.toThrow('changed');
    await vi.waitFor(() => expect(mocks.habits).toHaveBeenCalledTimes(1));
    mocks.generation++;
    const afterCommit = service.ensureDemoCache('aa');
    expect(afterCommit).not.toBe(earlier);
    release({});
    await rejected;
    await expect(afterCommit).resolves.toMatchObject({ checksum: 'aa' });
    expect(mocks.write).toHaveBeenCalledTimes(1);
    expect(mocks.habits).toHaveBeenCalledTimes(2);
  });
  it('serves a valid cache without scanning positions or recomputing personal facts', async () => {
    mocks.read.mockResolvedValue({ revision: 'revision-1', calculations: { habits: 2, metrics: 4 }, checksum: 'aa' });
    const result = await service.loadDemoCaches(['aa']);
    expect(result).toHaveLength(1);
    expect(mocks.habits).not.toHaveBeenCalled();
    expect(mocks.metrics).not.toHaveBeenCalled();
    expect(mocks.write).not.toHaveBeenCalled();
    expect(progress.snapshot()).toMatchObject({ phase: 'idle', total: 0, isBlocking: false });
  });

  it('does not accept old metadata invalidated while another descriptor is still pending', async () => {
    let finishDiscovery: () => void = () => {};
    mocks.descriptor.mockImplementation((checksum: string) =>
      Promise.resolve({ match: { checksum, demoPath: `/${checksum}.dem` }, revision: 'revision-2' }),
    );
    mocks.descriptor.mockResolvedValueOnce({
      match: { checksum: 'aa', demoPath: '/aa.dem' },
      revision: 'revision-1',
    });
    mocks.descriptor.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishDiscovery = () => resolve({ match: { checksum: 'bb', demoPath: '/bb.dem' }, revision: 'revision-2' });
        }),
    );
    mocks.read.mockImplementation((_directory: string, checksum: string) =>
      Promise.resolve({
        checksum,
        calculations: { habits: 2, metrics: 4 },
        revision: checksum === 'aa' ? 'revision-1' : 'revision-2',
      }),
    );
    const run = service.loadDemoCaches(['aa', 'bb']);
    await vi.waitFor(() => expect(mocks.descriptor).toHaveBeenCalledTimes(2));
    mocks.generation++;
    finishDiscovery();
    const results = await run;
    expect(results.map((cache) => [cache.checksum, cache.revision])).toEqual([
      ['aa', 'revision-2'],
      ['bb', 'revision-2'],
    ]);
    expect(mocks.habits).toHaveBeenCalledTimes(1);
    expect(mocks.metrics).toHaveBeenCalledTimes(1);
  });

  it('deduplicates concurrent consumers and rebuilds a stale revision', async () => {
    mocks.read.mockResolvedValue({ revision: 'old' });
    let release: (value: object) => void = () => {};
    mocks.habits.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const first = service.ensureDemoCache('aa');
    const second = service.ensureDemoCache('aa');
    expect(first).toBe(second);
    await vi.waitFor(() => expect(mocks.habits).toHaveBeenCalledTimes(1));
    expect(progress.snapshot()).toMatchObject({ caching: 1, completed: 0, isBlocking: true });
    release({});
    await Promise.all([first, second]);
    expect(mocks.metrics).toHaveBeenCalledTimes(1);
    expect(mocks.write).toHaveBeenCalledTimes(1);
  });

  it('serializes heavy cache builds across different demos', async () => {
    let release: (value: object) => void = () => {};
    mocks.habits.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const first = service.ensureDemoCache('aa');
    const second = service.ensureDemoCache('bb');
    await vi.waitFor(() => expect(mocks.habits).toHaveBeenCalledTimes(1));
    expect(mocks.habits).toHaveBeenCalledWith(expect.objectContaining({ checksum: 'aa' }), expect.any(AbortSignal), []);
    release({});
    await Promise.all([first, second]);
    expect(mocks.habits).toHaveBeenCalledTimes(2);
  });

  it('waits for atomic persistence and cross-match aggregation before allowing 100 percent', async () => {
    let finishWrite: () => void = () => {};
    let finishProfile: () => void = () => {};
    mocks.write.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishWrite = resolve;
        }),
    );
    const aggregate = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishProfile = resolve;
        }),
    );
    const run = service.loadDemoCaches(['aa'], aggregate);
    await vi.waitFor(() => expect(mocks.write).toHaveBeenCalledTimes(1));
    expect(progress.snapshot()).toMatchObject({ caching: 1, completed: 0, isBlocking: true });
    finishWrite();
    await vi.waitFor(() => expect(aggregate).toHaveBeenCalledTimes(1));
    expect(progress.snapshot()).toMatchObject({
      profiling: 1,
      completed: 0,
      isBlocking: true,
      currentFiles: [{ index: 1 }],
    });
    finishProfile();
    await run;
    expect(progress.snapshot()).toMatchObject({ completed: 1, percent: 100, isBlocking: false });
  });

  it('does not unlock a real rebuild when another consumer of the same demo is still merging', async () => {
    let finish: () => void = () => {};
    const slow = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const first = service.loadDemoCaches(['aa'], slow);
    const second = service.loadDemoCaches(['aa']);
    await second;
    await vi.waitFor(() => expect(slow).toHaveBeenCalledTimes(1));
    expect(progress.snapshot().isBlocking).toBe(true);
    expect(progress.snapshot().percent).toBeLessThan(100);
    finish();
    await first;
    expect(progress.snapshot()).toMatchObject({ isBlocking: false, percent: 100 });
  });

  it('leaves global progress unchanged during slow or repeated cache-hit page requests', async () => {
    mocks.read.mockResolvedValue({ revision: 'revision-1', calculations: { habits: 2, metrics: 4 }, checksum: 'aa' });
    progress.update('/other-import.dem', 'analyzing');
    const before = progress.snapshot();
    let finish: () => void = () => {};
    const callback = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const first = service.loadDemoCaches(['aa'], callback);
    await vi.waitFor(() => expect(callback).toHaveBeenCalledTimes(1));
    expect(progress.snapshot()).toEqual(before);
    await service.loadDemoCaches(['aa']);
    expect(progress.snapshot()).toEqual(before);
    finish();
    await first;
    expect(progress.snapshot()).toEqual(before);
    expect(mocks.habits).not.toHaveBeenCalled();
  });

  it('tracks only stale files while preserving callback order and the full selected total', async () => {
    mocks.read.mockImplementation((_directory: string, checksum: string) =>
      Promise.resolve(
        checksum === 'aa'
          ? { revision: 'revision-1', calculations: { habits: 2, metrics: 4 }, checksum: 'aa' }
          : undefined,
      ),
    );
    const calls: { checksum: string; index: number; total: number }[] = [];
    await service.loadDemoCaches(['aa', 'bb'], (cache, index, total) => {
      calls.push({ checksum: cache.checksum, index, total });
    });
    expect(calls).toEqual([
      { checksum: 'aa', index: 1, total: 2 },
      { checksum: 'bb', index: 2, total: 2 },
    ]);
    expect(mocks.habits).toHaveBeenCalledTimes(1);
    expect(progress.snapshot()).toMatchObject({ total: 1, completed: 1, isBlocking: false });
  });

  it('keeps a mixed rebuild batch blocked through the final cache-hit aggregation callback', async () => {
    mocks.read.mockImplementation((_directory: string, checksum: string) =>
      Promise.resolve(
        checksum === 'bb'
          ? { revision: 'revision-1', calculations: { habits: 2, metrics: 4 }, checksum: 'bb' }
          : undefined,
      ),
    );
    let finish: () => void = () => {};
    const callback = vi.fn((_cache, index: number) =>
      index === 2
        ? new Promise<void>((resolve) => {
            finish = resolve;
          })
        : undefined,
    );
    const run = service.loadDemoCaches(['aa', 'bb'], callback);
    await vi.waitFor(() => expect(callback).toHaveBeenCalledTimes(2));
    expect(progress.snapshot()).toMatchObject({ total: 1, completed: 1, isBlocking: true, percent: 99 });
    finish();
    await run;
    expect(progress.snapshot()).toMatchObject({ total: 1, completed: 1, isBlocking: false, percent: 100 });
  });

  it('records cache failures and retries from the database without invoking an analyzer', async () => {
    mocks.write.mockRejectedValueOnce(new Error('disk full'));
    await expect(service.loadDemoCaches(['aa', 'bb'])).rejects.toThrow('disk full');
    expect(progress.snapshot()).toMatchObject({
      completed: 1,
      failed: 1,
      isBlocking: false,
      failures: [{ reason: 'cache' }],
    });
    expect(service.getDemoCacheFailures().get('/aa.dem')?.checksum).toBe('aa');
    await service.retryFailedDemoCaches();
    expect(service.getDemoCacheFailures().size).toBe(0);
    expect(progress.snapshot()).toMatchObject({ completed: 1, failed: 0, isBlocking: false });
  });

  it('never writes a result invalidated during aggregation or resurrects a deleted match after rename', async () => {
    mocks.habits.mockImplementationOnce(() => {
      mocks.generation++;
      return Promise.resolve({});
    });
    await expect(service.ensureDemoCache('aa')).rejects.toThrow('changed');
    expect(mocks.write).not.toHaveBeenCalled();
    mocks.write.mockImplementationOnce(() => {
      mocks.generation++;
      return Promise.resolve();
    });
    await expect(service.ensureDemoCache('bb')).rejects.toThrow('removed');
    expect(mocks.remove).toHaveBeenCalledWith('/qa/demodata', 'bb');
  });

  it('does not leave files pending if a requested match was removed before descriptor discovery', async () => {
    mocks.descriptor.mockRejectedValueOnce(new Error('removed'));
    await expect(service.loadDemoCaches(['aa', 'bb'])).rejects.toThrow('removed');
    expect(progress.snapshot().isBlocking).toBe(false);
  });
  it('can retry a temporary metadata failure after insertion using only the database', async () => {
    mocks.descriptor.mockRejectedValueOnce(new Error('temporary connection problem'));
    await expect(service.ensureDemoCache('aa', '/aa.dem')).rejects.toThrow('connection');
    expect(service.getDemoCacheFailures().get('/aa.dem')?.checksum).toBe('aa');
    await service.retryFailedDemoCaches();
    expect(service.getDemoCacheFailures().size).toBe(0);
    expect(progress.snapshot()).toMatchObject({ completed: 1, isBlocking: false });
  });

  it('cancels an owned rebuild without overwriting the old file and does not restart until explicit retry', async () => {
    mocks.read.mockResolvedValue({ revision: 'old', checksum: 'aa' });
    mocks.habits.mockImplementationOnce(
      (_match, signal: AbortSignal) =>
        new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        }),
    );
    const run = service.ensureDemoCache('aa');
    const rejected = expect(run).rejects.toThrow('cancelled');
    await vi.waitFor(() => expect(mocks.habits).toHaveBeenCalledTimes(1));
    service.cancelDemoCacheBuilds(['aa']);
    await rejected;
    expect(mocks.write).not.toHaveBeenCalled();
    expect(mocks.remove).not.toHaveBeenCalled();
    await expect(service.ensureDemoCache('aa')).rejects.toThrow('cancelled');
    expect(mocks.habits).toHaveBeenCalledTimes(1);
    await service.retryFailedDemoCaches();
    expect(mocks.habits).toHaveBeenCalledTimes(2);
    expect(mocks.write).toHaveBeenCalledTimes(1);
  });

  it('allows existing summaries to remain available when a different demo cache cannot rebuild', async () => {
    mocks.read.mockImplementation((_directory: string, checksum: string) =>
      Promise.resolve(
        checksum === 'aa'
          ? { revision: 'revision-1', calculations: { habits: 2, metrics: 4 }, checksum: 'aa' }
          : undefined,
      ),
    );
    mocks.habits.mockRejectedValueOnce(new Error('cancelled'));
    const loaded = vi.fn();
    const results = await service.loadDemoCaches(['aa', 'bb'], loaded, { allowPartial: true });
    expect(results.map((cache) => cache.checksum)).toEqual(['aa']);
    expect(loaded).toHaveBeenCalledWith(expect.objectContaining({ checksum: 'aa' }), 1, 2);
    expect(progress.snapshot()).toMatchObject({ failed: 1, isBlocking: false });
  });
});

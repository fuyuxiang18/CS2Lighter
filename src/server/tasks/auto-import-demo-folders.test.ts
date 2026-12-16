import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import type { Analysis } from 'csdm/common/types/analysis';
import { AnalysisStatus } from 'csdm/common/types/analysis-status';

const mocks = vi.hoisted(() => ({
  stat: vi.fn(),
  readJson: vi.fn(),
  outputJson: vi.fn(),
  outputFile: vi.fn(),
  move: vi.fn(),
  glob: vi.fn(),
  complete: vi.fn(),
  listArchive: vi.fn(),
  extractArchive: vi.fn(),
  checksums: vi.fn(),
  demo: vi.fn(),
  incomplete: new Map<string, { checksum: string; demoPath: string; startedAt: string; status: 'failed' }>(),
  settings: {
    folders: [{ path: '/library', includeSubFolders: true }],
    analyze: { autoAnalyzeFolders: true },
    autoExtractDemosFromArchives: [] as string[],
  },
  analyses: [] as Analysis[],
  add: vi.fn(),
  completion: undefined as ((analysis: Analysis) => void) | undefined,
}));
vi.mock('fs-extra', () => ({
  default: {
    stat: mocks.stat,
    readJson: mocks.readJson,
    outputJson: mocks.outputJson,
    outputFile: mocks.outputFile,
    move: mocks.move,
  },
}));
vi.mock('csdm/node/settings/get-settings', () => ({ getSettings: () => Promise.resolve(mocks.settings) }));
vi.mock('csdm/node/filesystem/glob', () => ({ glob: mocks.glob }));
vi.mock('csdm/node/filesystem/get-app-folder-path', () => ({ getAppFolderPath: () => '/profile' }));
vi.mock('csdm/node/demo/get-demo-from-file-path', () => ({
  getDemoFromFilePath: mocks.demo,
}));
vi.mock('csdm/node/database/matches/match-import-state', () => ({
  getIncompleteMatchImports: () => Promise.resolve(mocks.incomplete),
  isMatchImportActive: () => false,
}));
vi.mock('csdm/node/demo/has-complete-source2-demo', () => ({ hasCompleteSource2Demo: mocks.complete }));
vi.mock('csdm/node/demo/demo-archive-extraction', () => ({
  getDemosToExtractFromArchive: mocks.listArchive,
  extractDemosFromArchive: mocks.extractArchive,
}));
vi.mock('csdm/node/database/matches/fetch-match-checksums', () => ({ fetchMatchChecksums: mocks.checksums }));
vi.mock('csdm/node/database/database', () => ({ isDatabaseConnected: () => true }));
vi.mock('csdm/server/update-maintenance', () => ({ isUpdateMaintenance: () => false }));
vi.mock('csdm/node/demo-cache/demo-cache-service', () => ({
  getDemoCacheFailures: () => new Map(),
  retryFailedDemoCaches: () => Promise.resolve(),
}));
vi.mock('csdm/server/server', () => ({ server: { sendPushMessage: vi.fn() } }));
vi.mock('csdm/server/analyses-listener', () => ({
  analysesListener: {
    getAnalyses: () => mocks.analyses,
    addDemosToAnalyses: mocks.add,
    onAnalysisCompleted: (fn: (analysis: Analysis) => void) => {
      mocks.completion = fn;
      return () => {
        mocks.completion = undefined;
      };
    },
  },
}));
vi.stubGlobal('logger', { log: vi.fn(), warn: vi.fn(), error: vi.fn() });

let watcher: typeof import('./auto-import-demo-folders');
let progress: (typeof import('../import-progress'))['importProgress'];

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(0);
  vi.clearAllMocks();
  mocks.settings = {
    folders: [{ path: '/library', includeSubFolders: true }],
    analyze: { autoAnalyzeFolders: true },
    autoExtractDemosFromArchives: [],
  };
  mocks.analyses = [];
  mocks.incomplete.clear();
  mocks.demo.mockImplementation((filePath: string) => Promise.resolve({ filePath, checksum: 'a11ce' }));
  mocks.glob.mockResolvedValue(['/library/one.dem']);
  mocks.stat.mockResolvedValue({ size: 100, mtimeMs: 0, isFile: () => true });
  mocks.readJson.mockRejectedValue({ code: 'ENOENT' });
  mocks.complete.mockResolvedValue(true);
  mocks.checksums.mockResolvedValue([]);
  mocks.listArchive.mockResolvedValue([{ destinationPath: '/library/one.dem', entryName: 'one.dem', size: 500 }]);
  mocks.extractArchive.mockImplementation(() => {
    mocks.glob.mockResolvedValue(['/library/one.zip', '/library/one.dem']);
    return Promise.resolve();
  });
  mocks.add.mockImplementation((demos: { filePath: string; checksum: string }[]) => {
    mocks.analyses.push(...demos.map((demo) => ({ demoPath: demo.filePath, demoChecksum: demo.checksum }) as Analysis));
    return Promise.resolve();
  });
  watcher = await import('./auto-import-demo-folders');
  progress = (await import('../import-progress')).importProgress;
});

afterEach(() => {
  watcher.stopAutoImportDemoFolders();
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe('automatic folder import progress', () => {
  it('does not strand waiting ZIP tasks after a failed database preflight', async () => {
    mocks.settings.autoExtractDemosFromArchives.push('zip');
    mocks.glob.mockResolvedValue(['/library/one.zip']);
    mocks.checksums.mockRejectedValueOnce(new Error('offline'));
    watcher.startAutoImportDemoFolders();
    await vi.advanceTimersByTimeAsync(10000);
    expect(progress.snapshot()).toMatchObject({ waiting: 0, isBlocking: false });
    expect(mocks.extractArchive).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5000);
    expect(mocks.add).toHaveBeenCalledTimes(1);
  });

  it('respects disabling ZIP while the extraction was running', async () => {
    mocks.settings.autoExtractDemosFromArchives.push('zip');
    mocks.glob.mockResolvedValue(['/library/one.zip']);
    mocks.extractArchive.mockImplementationOnce(() => {
      mocks.settings.autoExtractDemosFromArchives = [];
      return Promise.resolve();
    });
    watcher.startAutoImportDemoFolders();
    await vi.advanceTimersByTimeAsync(10000);
    expect(mocks.add).not.toHaveBeenCalled();
    expect(progress.snapshot().isBlocking).toBe(false);
  });

  it('removes an obsolete ZIP failure even when a separate analysis keeps the batch open', async () => {
    mocks.settings.autoExtractDemosFromArchives.push('zip');
    mocks.glob.mockResolvedValue(['/library/one.zip', '/library/other.dem']);
    mocks.extractArchive.mockRejectedValueOnce(new Error('Insufficient space'));
    watcher.startAutoImportDemoFolders();
    await vi.advanceTimersByTimeAsync(10000);
    expect(progress.snapshot()).toMatchObject({ failed: 1, pending: 1 });
    mocks.glob.mockResolvedValue(['/library/other.dem']);
    await vi.advanceTimersByTimeAsync(5000);
    expect(progress.snapshot()).toMatchObject({ failed: 0, pending: 1 });
  });

  it('never rereads a duplicate while the first recording is still being analyzed', async () => {
    mocks.glob.mockResolvedValue(['/library/one.dem', '/library/nested/copy.dem']);
    watcher.startAutoImportDemoFolders();
    await vi.advanceTimersByTimeAsync(35000);
    expect(mocks.add).toHaveBeenCalledTimes(1);
    expect(mocks.complete).toHaveBeenCalledTimes(2);
    expect(progress.snapshot()).toMatchObject({ pending: 1, skipped: 1 });
  });

  it('does not retry a removed folder or excluded subfolder', async () => {
    mocks.glob.mockResolvedValue(['/library/one.dem', '/library/nested/copy.dem']);
    mocks.complete.mockResolvedValue(false);
    watcher.startAutoImportDemoFolders();
    await vi.advanceTimersByTimeAsync(10000);
    expect(progress.snapshot().failed).toBe(2);
    mocks.settings.folders[0].includeSubFolders = false;
    mocks.complete.mockResolvedValue(true);
    await watcher.retryFailedImports();
    expect(mocks.complete).toHaveBeenCalledTimes(3);
    expect(mocks.add).toHaveBeenCalledTimes(1);
    expect(progress.snapshot()).toMatchObject({ pending: 1, skipped: 1 });
  });

  it('does not override a later cancellation when retrying old failures', async () => {
    mocks.complete.mockResolvedValue(false);
    watcher.startAutoImportDemoFolders();
    await vi.advanceTimersByTimeAsync(10000);
    const controls = await import('../import-queue-control');
    await controls.suppressDemoImport('/library/other.dem', 'a11ce');
    mocks.complete.mockResolvedValue(true);
    await watcher.retryFailedImports();
    expect(mocks.add).not.toHaveBeenCalled();
    expect(progress.snapshot()).toMatchObject({ skipped: 1, isBlocking: false });
  });

  it('offers a ZIP without writing, then extracts and queues its DEM once after opt-in', async () => {
    mocks.glob.mockResolvedValue(['/library/one.zip']);
    watcher.startAutoImportDemoFolders();
    await vi.advanceTimersByTimeAsync(5000);
    expect(progress.snapshot()).toMatchObject({ total: 0, zipOffer: { count: 1, bytes: 500 } });
    expect(mocks.extractArchive).not.toHaveBeenCalled();
    mocks.settings.autoExtractDemosFromArchives.push('zip');
    await vi.advanceTimersByTimeAsync(20000);
    expect(progress.snapshot()).toMatchObject({ total: 1, pending: 1, skipped: 0, zipOffer: undefined });
    expect(mocks.listArchive).toHaveBeenCalledTimes(1);
    expect(mocks.extractArchive).toHaveBeenCalledTimes(1);
    expect(mocks.add).toHaveBeenCalledTimes(1);
  });

  it('waits for archive stability and retries a failed extraction without feeding ZIP bytes to the demo parser', async () => {
    mocks.settings.autoExtractDemosFromArchives.push('zip');
    mocks.glob.mockResolvedValue(['/library/one.zip']);
    mocks.extractArchive.mockRejectedValueOnce(new Error('No disk space'));
    watcher.startAutoImportDemoFolders();
    await vi.advanceTimersByTimeAsync(5000);
    expect(progress.snapshot().checkingArchives).toBe(1);
    expect(mocks.extractArchive).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(15000);
    expect(mocks.extractArchive).toHaveBeenCalledTimes(1);
    expect(progress.snapshot()).toMatchObject({ failed: 1, isBlocking: false, failures: [{ reason: 'archive' }] });
    expect(mocks.complete).not.toHaveBeenCalled();
    await watcher.retryFailedImports();
    expect(mocks.extractArchive).toHaveBeenCalledTimes(2);
    expect(mocks.complete).toHaveBeenCalledTimes(1);
    expect(mocks.complete.mock.calls[0][0]).toMatch(/one\.dem$/);
    expect(progress.snapshot()).toMatchObject({ total: 1, pending: 1, failed: 0 });
  });
  it('discovers the startup batch before parsing and keeps a duplicate copy out of the queue', async () => {
    mocks.glob.mockResolvedValue(['/library/one.dem', '/library/nested/copy.dem']);
    watcher.startAutoImportDemoFolders();
    await vi.advanceTimersByTimeAsync(0);
    expect(progress.snapshot()).toMatchObject({ total: 2, waiting: 2, isBlocking: true });
    await vi.advanceTimersByTimeAsync(10000);
    expect(mocks.add).toHaveBeenCalledTimes(1);
    expect(progress.snapshot()).toMatchObject({ total: 2, pending: 1, skipped: 1, isBlocking: true });
  });

  it('makes incomplete files visible as failed, unlocks browsing, and retries explicitly without modifying files', async () => {
    mocks.complete.mockResolvedValue(false);
    watcher.startAutoImportDemoFolders();
    await vi.advanceTimersByTimeAsync(10000);
    expect(progress.snapshot()).toMatchObject({
      failed: 1,
      isBlocking: false,
      percent: 100,
      failures: [{ reason: 'incomplete' }],
    });
    expect(mocks.add).not.toHaveBeenCalled();
    mocks.complete.mockResolvedValue(true);
    mocks.settings.analyze.autoAnalyzeFolders = false;
    await watcher.retryFailedImports();
    expect(mocks.add).toHaveBeenCalledTimes(1);
    expect(progress.snapshot()).toMatchObject({ pending: 1, failed: 0, isBlocking: true });
  });

  it('bounds blocking for a continuously growing file and imports once it becomes stable', async () => {
    mocks.stat.mockImplementation(() =>
      Promise.resolve({ size: 100 + Date.now(), mtimeMs: Date.now(), isFile: () => true }),
    );
    watcher.startAutoImportDemoFolders();
    await vi.advanceTimersByTimeAsync(20000);
    expect(progress.snapshot()).toMatchObject({
      skipped: 1,
      waiting: 0,
      isBlocking: false,
      failures: [{ reason: 'unstable' }],
    });
    await vi.advanceTimersByTimeAsync(15000);
    expect(progress.snapshot().isBlocking).toBe(false);
    expect(mocks.add).not.toHaveBeenCalled();
    mocks.stat.mockResolvedValue({ size: 35100, mtimeMs: 35000, isFile: () => true });
    await vi.advanceTimersByTimeAsync(10000);
    expect(mocks.add).toHaveBeenCalledTimes(1);
    expect(progress.snapshot().isBlocking).toBe(true);
  });

  it('releases waiting files when automatic analysis is switched off', async () => {
    watcher.startAutoImportDemoFolders();
    await vi.advanceTimersByTimeAsync(0);
    expect(progress.snapshot().isBlocking).toBe(true);
    mocks.settings.analyze.autoAnalyzeFolders = false;
    await vi.advanceTimersByTimeAsync(5000);
    expect(progress.snapshot()).toMatchObject({ skipped: 1, isBlocking: false });
    mocks.settings.analyze.autoAnalyzeFolders = true;
    await vi.advanceTimersByTimeAsync(5000);
    expect(progress.snapshot()).toMatchObject({ waiting: 1, isBlocking: true });
  });

  it('settles duplicate files during an explicit retry rather than leaving them pending forever', async () => {
    mocks.glob.mockResolvedValue(['/library/one.dem', '/library/nested/copy.dem']);
    mocks.complete.mockResolvedValue(false);
    watcher.startAutoImportDemoFolders();
    await vi.advanceTimersByTimeAsync(10000);
    expect(progress.snapshot().failed).toBe(2);
    mocks.complete.mockResolvedValue(true);
    await watcher.retryFailedImports();
    expect(mocks.add).toHaveBeenCalledTimes(1);
    expect(progress.snapshot()).toMatchObject({ total: 2, pending: 1, skipped: 1, failed: 0 });
  });

  it('does not unlock when the same file is queued manually while retry preflight is running', async () => {
    mocks.complete.mockResolvedValue(false);
    watcher.startAutoImportDemoFolders();
    await vi.advanceTimersByTimeAsync(10000);
    const filePath = progress.snapshot().failures[0].filePath;
    let finishCheck: (value: boolean) => void = () => {};
    mocks.complete.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          finishCheck = resolve;
        }),
    );
    const retry = watcher.retryFailedImports();
    await vi.advanceTimersByTimeAsync(0);
    mocks.analyses.push({ demoPath: filePath, demoChecksum: 'a11ce' } as Analysis);
    progress.update(filePath, 'analyzing');
    finishCheck(true);
    await retry;
    expect(progress.snapshot()).toMatchObject({ analyzing: 1, skipped: 0, isBlocking: true });
    expect(mocks.add).not.toHaveBeenCalled();
  });

  it('keeps every known and newly discovered copy cancelled until any copy is explicitly selected', async () => {
    mocks.glob.mockResolvedValue(['/library/one.dem', '/library/nested/copy.dem']);
    watcher.startAutoImportDemoFolders();
    await vi.advanceTimersByTimeAsync(10000);
    expect(mocks.add).toHaveBeenCalledTimes(1);
    const original = mocks.analyses[0];
    const controls = await import('../import-queue-control');
    await controls.suppressDemoImport(original.demoPath, original.demoChecksum);
    mocks.analyses = [];
    mocks.completion?.({ ...original, status: AnalysisStatus.Cancelled, output: '' });
    const initialDemoReads = mocks.demo.mock.calls.length;
    const initialFramingReads = mocks.complete.mock.calls.length;
    await vi.advanceTimersByTimeAsync(15000);
    expect(mocks.add).toHaveBeenCalledTimes(1);
    expect(mocks.demo).toHaveBeenCalledTimes(initialDemoReads);
    expect(mocks.complete).toHaveBeenCalledTimes(initialFramingReads);

    mocks.glob.mockResolvedValue(['/library/one.dem', '/library/nested/copy.dem', '/library/new-copy.dem']);
    await vi.advanceTimersByTimeAsync(15000);
    expect(mocks.add).toHaveBeenCalledTimes(1);
    expect(progress.snapshot().currentFiles).toHaveLength(0);
    const readsAfterNewCopy = mocks.demo.mock.calls.length;
    await vi.advanceTimersByTimeAsync(15000);
    expect(mocks.demo).toHaveBeenCalledTimes(readsAfterNewCopy);

    await controls.allowDemoImport('/library/new-copy.dem', 'a11ce');
    await vi.advanceTimersByTimeAsync(5000);
    expect(mocks.add).toHaveBeenCalledTimes(2);
    expect(mocks.add.mock.calls[1][0][0].checksum).toBe('a11ce');
  });

  it('imports a changed recording with a new checksum without restoring the cancelled old copies', async () => {
    const controls = await import('../import-queue-control');
    await controls.suppressDemoImport('/library/one.dem', 'a11ce');
    watcher.startAutoImportDemoFolders();
    await vi.advanceTimersByTimeAsync(10000);
    expect(mocks.add).not.toHaveBeenCalled();
    mocks.stat.mockResolvedValue({ size: 200, mtimeMs: 10000, isFile: () => true });
    mocks.demo.mockImplementation((filePath: string) => Promise.resolve({ filePath, checksum: 'b22ce' }));
    await vi.advanceTimersByTimeAsync(15000);
    expect(mocks.add).toHaveBeenCalledTimes(1);
    expect(mocks.add.mock.calls[0][0][0].checksum).toBe('b22ce');
    expect((await controls.getImportQueueControl()).suppressedChecksums).toEqual({ a11ce: true });
  });

  it('reports an interrupted save without automatically reparsing its original file or another copy', async () => {
    mocks.glob.mockResolvedValue(['/library/one.dem', '/library/nested/copy.dem']);
    mocks.incomplete.set('a11ce', {
      checksum: 'a11ce',
      demoPath: '/library/one.dem',
      startedAt: new Date(0).toISOString(),
      status: 'failed',
    });
    watcher.startAutoImportDemoFolders();
    await vi.advanceTimersByTimeAsync(10000);
    expect(mocks.add).not.toHaveBeenCalled();
    expect(progress.snapshot()).toMatchObject({ failed: 2, isBlocking: false });
    expect(progress.snapshot().failures.map((failure) => failure.reason)).toEqual(['insertion', 'insertion']);
    expect(mocks.demo).toHaveBeenCalledTimes(1);
  });
});

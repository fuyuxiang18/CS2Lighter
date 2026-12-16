import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { IPCChannel } from 'csdm/common/ipc-channel';
import { DatabaseMode } from 'csdm/common/types/database-mode';

type Handler = (
  event: { sender: object; senderFrame: object },
  action: string,
  id?: unknown,
  round?: unknown,
) => Promise<unknown>;
const mocks = vi.hoisted(() => ({
  handle: vi.fn<(channel: string, handler: Handler) => void>(),
  mainWindow: vi.fn(),
  settings: vi.fn(),
  lstat: vi.fn(),
  stat: vi.fn(),
  scan: vi.fn(),
  read: vi.fn(),
  replay: vi.fn(),
  clear: vi.fn(),
  release: vi.fn(),
}));
const app = new EventEmitter();
vi.mock('electron', () => ({ app, ipcMain: { handle: mocks.handle } }));
vi.mock('node:fs/promises', () => ({ lstat: mocks.lstat, stat: mocks.stat }));
vi.mock('./window-manager', () => ({ windowManager: { getMainWindow: mocks.mainWindow } }));
vi.mock('csdm/node/settings/get-settings', () => ({ getSettings: mocks.settings }));
vi.mock('csdm/node/database/embedded/embedded-postgresql-paths', () => ({
  getEmbeddedDatabaseFolderPath: () => 'mock-db',
}));
vi.mock('csdm/node/direct-review/service', () => ({
  scanDirectLibrary: mocks.scan,
  readDirectSummary: mocks.read,
  readDirectReplay: mocks.replay,
  clearDirectCache: mocks.clear,
  releaseDirectLibrary: mocks.release,
}));

const { directReviewBusy, registerDirectReview } = await import('./register-direct-review');
const webContents = Object.assign(new EventEmitter(), { mainFrame: {} });
const event = { sender: webContents, senderFrame: webContents.mainFrame };
const folders = [{ path: 'legacy', includeSubFolders: false }];
const directFolders = [{ path: 'direct', includeSubFolders: false }];
let handle: Handler;
function request(action: string, id?: unknown, round?: unknown) {
  return handle(event, action, id, round);
}

describe('direct review IPC', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.mainWindow.mockReturnValue({ webContents, isDestroyed: () => false });
    mocks.settings.mockResolvedValue({ database: { mode: DatabaseMode.Embedded }, folders, directFolders });
    registerDirectReview();
    expect(mocks.handle.mock.calls[0][0]).toBe(IPCChannel.DirectReview);
    handle = mocks.handle.mock.calls[0][1];
    app.emit('web-contents-created', {}, webContents);
  });
  afterEach(async () => {
    await request('release');
    webContents.removeAllListeners();
    app.removeAllListeners();
  });

  it('rejects requests from a subframe or another window before reading settings', async () => {
    await expect(handle({ ...event, senderFrame: {} }, 'scan')).rejects.toThrow('direct-invalid');
    await expect(handle({ ...event, sender: { mainFrame: event.senderFrame } }, 'clear')).rejects.toThrow(
      'direct-invalid',
    );
    expect(mocks.settings).not.toHaveBeenCalled();
    expect(mocks.clear).not.toHaveBeenCalled();
  });

  it('uses legacy folders only until the user chooses a direct list, including an empty one', async () => {
    mocks.settings.mockResolvedValueOnce({ folders });
    await request('scan');
    expect(mocks.scan).toHaveBeenCalledWith(folders, expect.any(AbortSignal));
    await request('scan');
    expect(mocks.scan).toHaveBeenLastCalledWith(directFolders, expect.any(AbortSignal));
    await request('read', 'demo');
    expect(mocks.read).toHaveBeenCalledExactlyOnceWith('demo', expect.any(AbortSignal));
    mocks.settings.mockResolvedValue({ folders, directFolders: [] });
    await expect(request('read', 'demo')).rejects.toThrow('direct-stale');
    await expect(request('replay', 'demo', 1)).rejects.toThrow('direct-stale');
    await request('scan');
    expect(mocks.scan).toHaveBeenLastCalledWith([], expect.any(AbortSignal));
    expect(mocks.read).toHaveBeenCalledTimes(1);
    expect(mocks.replay).not.toHaveBeenCalled();
  });

  it('requires a current scan and a positive integer round, then forgets the scan on reload', async () => {
    await expect(request('read', 'demo')).rejects.toThrow('direct-stale');
    await request('scan');
    for (const round of ['1', 0, -1, 1.2, Infinity]) {
      await expect(request('replay', 'demo', round)).rejects.toThrow('direct-invalid');
    }
    await request('replay', 'demo', 3);
    expect(mocks.replay).toHaveBeenCalledExactlyOnceWith('demo', 3, expect.any(AbortSignal));
    webContents.emit('did-start-loading');
    await Promise.resolve();
    expect(mocks.release).toHaveBeenCalledOnce();
    await expect(request('read', 'demo')).rejects.toThrow('direct-stale');
  });

  it('blocks concurrent work and revokes stale results even if the scanner finishes after cancellation', async () => {
    await request('scan');
    const pending = Promise.withResolvers<void>();
    const started = Promise.withResolvers<AbortSignal>();
    mocks.scan.mockImplementationOnce((_, signal) => {
      started.resolve(signal);
      return pending.promise;
    });
    const scan = request('scan');
    const signal = await started.promise;
    expect(directReviewBusy()).toBe(true);
    await expect(request('clear')).rejects.toThrow('direct-busy');
    const cancel = request('cancel');
    expect(signal.aborted).toBe(true);
    expect(directReviewBusy()).toBe(true);
    pending.resolve();
    await expect(scan).rejects.toThrow('direct-cancelled');
    await cancel;
    expect(directReviewBusy()).toBe(false);
    await expect(request('read', 'demo')).rejects.toThrow('direct-stale');
    await request('clear');
    expect(mocks.clear).toHaveBeenCalledOnce();
  });

  it('redacts unexpected errors and leaves the reader available for retry', async () => {
    mocks.scan.mockRejectedValueOnce(new Error('private directory'));
    await expect(request('scan')).rejects.toThrow(/^direct-invalid$/);
    expect(directReviewBusy()).toBe(false);
    await request('scan');
    expect(mocks.scan).toHaveBeenCalledTimes(2);
  });

  it('distinguishes inaccessible junctions from fresh installs and skips probing external databases', async () => {
    mocks.lstat.mockResolvedValue({ isSymbolicLink: () => true });
    mocks.stat.mockRejectedValueOnce({ code: 'ENOENT' }).mockResolvedValueOnce({ isDirectory: () => true });
    await expect(request('database-available')).resolves.toBe(false);
    await expect(request('database-available')).resolves.toBe(true);
    mocks.lstat.mockRejectedValueOnce({ code: 'ENOENT' }).mockRejectedValueOnce({ code: 'EACCES' });
    await expect(request('database-available')).resolves.toBe(true);
    await expect(request('database-available')).resolves.toBe(false);
    mocks.settings.mockResolvedValueOnce({ database: { mode: DatabaseMode.External } });
    await expect(request('database-available')).resolves.toBe(true);
    expect(mocks.lstat).toHaveBeenCalledTimes(4);
    expect(mocks.stat).toHaveBeenCalledTimes(2);
  });
});

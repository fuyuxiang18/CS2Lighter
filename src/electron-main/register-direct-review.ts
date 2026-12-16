import { app, ipcMain } from 'electron';
import { lstat, stat } from 'node:fs/promises';
import { IPCChannel } from 'csdm/common/ipc-channel';
import { DatabaseMode } from 'csdm/common/types/database-mode';
import { getSettings } from 'csdm/node/settings/get-settings';
import { getEmbeddedDatabaseFolderPath } from 'csdm/node/database/embedded/embedded-postgresql-paths';
import {
  releaseDirectLibrary,
  clearDirectCache,
  readDirectReplay,
  readDirectSummary,
  scanDirectLibrary,
} from 'csdm/node/direct-review/service';
import { windowManager } from './window-manager';

let active: { controller: AbortController; done: Promise<unknown> } | undefined;
let scannedFolders: string | undefined;
export function directReviewBusy() {
  return active !== undefined;
}

async function databaseAvailable() {
  const settings = await getSettings();
  if (settings.database.mode !== DatabaseMode.Embedded) return true;
  const folder = getEmbeddedDatabaseFolderPath();
  try {
    // A missing folder is a fresh installation. An inaccessible junction must not be replaced.
    const info = await lstat(folder);
    return info.isSymbolicLink()
      ? await stat(folder).then(
          (target) => target.isDirectory(),
          () => false,
        )
      : info.isDirectory();
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT';
  }
}

async function perform(action: string, id: unknown, round: unknown, signal: AbortSignal) {
  if (action === 'clear') return clearDirectCache();
  const settings = await getSettings();
  const folders = settings.directFolders ?? settings.folders;
  const signature = JSON.stringify(folders);
  signal.throwIfAborted();
  if (action === 'scan') {
    scannedFolders = undefined;
    const library = await scanDirectLibrary(folders, signal);
    signal.throwIfAborted();
    scannedFolders = signature;
    return library;
  }
  if (signature !== scannedFolders || typeof id !== 'string') throw new Error('direct-stale');
  if (action === 'read') return readDirectSummary(id, signal);
  if (action === 'restore') return readDirectSummary(id, signal, true);
  if (action === 'replay' && typeof round === 'number' && Number.isSafeInteger(round) && round > 0) {
    return readDirectReplay(id, round, signal);
  }
  throw new Error('direct-invalid');
}

async function cancelReader() {
  const task = active;
  if (!task) return;
  task.controller.abort(new Error('direct-cancelled'));
  await task.done.catch(() => undefined);
}

async function releaseReader() {
  await cancelReader();
  scannedFolders = undefined;
  releaseDirectLibrary();
}

export function registerDirectReview() {
  app.on('before-quit', () => void releaseReader());
  app.on('web-contents-created', (_, contents) => {
    const release = () => {
      const window = windowManager.getMainWindow();
      if (!window || window.isDestroyed() || window.webContents === contents) void releaseReader();
    };
    contents.on('did-start-loading', release);
    contents.on('render-process-gone', release);
    contents.on('destroyed', release);
  });
  ipcMain.handle(IPCChannel.DirectReview, async (event, action: string, id?: unknown, round?: unknown) => {
    const window = windowManager.getMainWindow();
    if (!window || event.sender !== window.webContents || event.senderFrame !== event.sender.mainFrame)
      throw new Error('direct-invalid');
    if (action === 'release') return releaseReader();
    if (action === 'cancel') return cancelReader();
    if (action === 'database-available') return databaseAvailable();
    if (active) throw new Error('direct-busy');
    const controller = new AbortController();
    const done = perform(action, id, round, controller.signal);
    active = { controller, done };
    try {
      return await done;
    } catch (error) {
      if (controller.signal.aborted) throw new Error('direct-cancelled');
      if (error instanceof Error && /^direct-[a-z]+$/.test(error.message)) throw error;
      throw new Error('direct-invalid');
    } finally {
      active = undefined;
    }
  });
}

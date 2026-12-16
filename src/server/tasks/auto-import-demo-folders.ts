import path from 'node:path';
import fs from 'fs-extra';
import { getSettings } from 'csdm/node/settings/get-settings';
import type { Folder } from 'csdm/node/settings/settings';
import { glob } from 'csdm/node/filesystem/glob';
import { getAppFolderPath } from 'csdm/node/filesystem/get-app-folder-path';
import { getDemoFromFilePath } from 'csdm/node/demo/get-demo-from-file-path';
import { hasCompleteSource2Demo } from 'csdm/node/demo/has-complete-source2-demo';
import { fetchMatchChecksums } from 'csdm/node/database/matches/fetch-match-checksums';
import { getIncompleteMatchImports, isMatchImportActive } from 'csdm/node/database/matches/match-import-state';
import { isDatabaseConnected } from 'csdm/node/database/database';
import { analysesListener } from 'csdm/server/analyses-listener';
import { AnalysisStatus } from 'csdm/common/types/analysis-status';
import { importProgress } from 'csdm/server/import-progress';
import { isUpdateMaintenance } from 'csdm/server/update-maintenance';
import { getDemoCacheFailures, retryFailedDemoCaches } from 'csdm/node/demo-cache/demo-cache-service';
import { normalizeDemoPath } from 'csdm/common/normalize-demo-path';
import { getImportQueueControl } from 'csdm/server/import-queue-control';
import { ArchiveFormat, supportedArchiveFormats } from 'csdm/common/types/archive-format';
import { DemoArchiveInbox } from './demo-archive-inbox';
import {
  DemoFileReadiness,
  getDemoFileFingerprint,
  parserRevision,
  shouldSkipDemoImport,
  type DemoImportRecord,
} from './demo-file-readiness';

const readiness = new DemoFileReadiness();
const inbox = new DemoArchiveInbox();
const records = new Map<string, DemoImportRecord>();
const pending = new Map<string, { filePath: string; fingerprint: string }>();
const scanIntervalMs = 5000;
const stableForMs = 10000;
const maximumBlockingWaitMs = 20000;
const reportedFingerprints = new Map<string, string>();
const waitingSince = new Map<string, number>();
const deferredFiles = new Set<string>();
let foldersSignature = '';
let initialDiscoveryPending = false;
let interval: NodeJS.Timeout | undefined;
let scanning = false;
let generation = 0;
let recordsLoaded = false;
let stopCompletionListener: (() => void) | undefined;
let writingState: Promise<void> = Promise.resolve();

function configuredDemo(filePath: string, folders: Folder[]) {
  if (path.extname(filePath).toLowerCase() !== '.dem') return false;
  const file = normalizeDemoPath(filePath);
  return folders.some((folder) => {
    const relative = path.relative(normalizeDemoPath(folder.path), file);
    return (
      relative !== '' &&
      !path.isAbsolute(relative) &&
      relative !== '..' &&
      !relative.startsWith('..' + path.sep) &&
      (folder.includeSubFolders || path.dirname(relative) === '.')
    );
  });
}

function getStatePath() {
  return path.join(getAppFolderPath(), 'folder-import-state.json');
}

async function loadRecords() {
  if (recordsLoaded) {
    return;
  }
  recordsLoaded = true;
  try {
    const saved: unknown = await fs.readJson(getStatePath());
    if (typeof saved !== 'object' || saved === null || Array.isArray(saved)) {
      return;
    }
    for (const [filePath, value] of Object.entries(saved)) {
      if (
        typeof value === 'object' &&
        value !== null &&
        'fingerprint' in value &&
        typeof value.fingerprint === 'string' &&
        'failed' in value &&
        typeof value.failed === 'boolean'
      ) {
        records.set(normalizeDemoPath(filePath), {
          fingerprint: value.fingerprint,
          failed: value.failed,
          checksum: 'checksum' in value && typeof value.checksum === 'string' ? value.checksum : undefined,
          reason: 'reason' in value && typeof value.reason === 'string' ? value.reason : undefined,
          message: 'message' in value && typeof value.message === 'string' ? value.message : undefined,
          parserRevision:
            'parserRevision' in value && typeof value.parserRevision === 'string' ? value.parserRevision : undefined,
        });
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      logger.warn('Unable to restore folder import state; files will be checked again');
      logger.error(error);
    }
  }
}

function saveRecords() {
  const snapshot = Object.fromEntries(records);
  writingState = writingState
    .then(async () => {
      const statePath = getStatePath();
      const temporaryPath = `${statePath}.tmp`;
      await fs.outputJson(temporaryPath, snapshot);
      await fs.move(temporaryPath, statePath, { overwrite: true });
    })
    .catch((error: unknown) => {
      logger.error('Unable to save folder import state');
      logger.error(error);
    });
}

async function scanFolders() {
  if (scanning || interval === undefined || !isDatabaseConnected() || isUpdateMaintenance()) {
    return;
  }
  scanning = true;
  const scanGeneration = generation;
  let changed = false;
  let progressDiscoveryStarted = false;
  function beginProgressDiscovery() {
    if (!progressDiscoveryStarted) {
      importProgress.beginDiscovery();
      progressDiscoveryStarted = true;
    }
  }
  try {
    const settings = await getSettings();
    const controls = await getImportQueueControl();
    if (controls.paused) return;
    if (settings.analyze.autoAnalyzeFolders === false) {
      inbox.clear();
      importProgress.setZipOffer();
      importProgress.reconcileArchiveFailures(new Map());
      readiness.clear();
      foldersSignature = '';
      reportedFingerprints.clear();
      waitingSince.clear();
      deferredFiles.clear();
      importProgress.settleWaiting('disabled');
      return;
    }
    const formats = supportedArchiveFormats.filter((format) => settings.autoExtractDemosFromArchives?.includes(format));
    const signature = JSON.stringify([settings.folders, formats]);
    if (signature !== foldersSignature) {
      foldersSignature = signature;
      reportedFingerprints.clear();
      waitingSince.clear();
      deferredFiles.clear();
      importProgress.settleWaiting('folder-removed');
      beginProgressDiscovery();
    }
    await loadRecords();
    const filePaths = new Set<string>();
    for (const folder of settings.folders) {
      try {
        const patterns = ['dem', ArchiveFormat.Zip, ...formats.filter((format) => format !== ArchiveFormat.Zip)].map(
          (extension) => (folder.includeSubFolders ? '**/*.' : '*.') + extension,
        );
        const files = await glob(patterns, {
          cwd: folder.path,
          absolute: true,
          caseSensitiveMatch: false,
          followSymbolicLinks: false,
        });
        for (const filePath of files) {
          filePaths.add(normalizeDemoPath(filePath));
        }
      } catch (error) {
        logger.warn(`Unable to scan demo folder ${folder.path}`);
        logger.error(error);
      }
    }
    const { jobs, offer, failures, checking } = await inbox.inspect(filePaths, formats, stableForMs);
    if (scanGeneration !== generation) return;
    importProgress.setZipOffer(offer, checking);
    importProgress.reconcileArchiveFailures(failures);
    for (const [filePath, message] of failures) {
      importProgress.update(filePath, 'failed', { reason: 'archive', message });
    }
    for (const filePath of filePaths) {
      if (path.extname(filePath).toLowerCase() !== '.dem') filePaths.delete(filePath);
    }
    if (jobs.size > 0 && !controls.paused) {
      beginProgressDiscovery();
      for (const filePath of jobs.keys()) {
        filePaths.add(filePath);
      }
    }
    readiness.removeMissingFiles(filePaths);
    for (const filePath of waitingSince.keys()) {
      if (!filePaths.has(filePath)) {
        waitingSince.delete(filePath);
        deferredFiles.delete(filePath);
        importProgress.update(filePath, 'skipped', { reason: 'removed' });
      }
    }
    if (filePaths.size === 0) {
      return;
    }
    const incompleteImports = await getIncompleteMatchImports();
    const knownChecksums = new Set(
      (await fetchMatchChecksums()).filter((checksum) => !incompleteImports.has(checksum)),
    );
    if (scanGeneration !== generation || controls.paused || !isDatabaseConnected() || isUpdateMaintenance()) return;
    const queuedThisScan = new Set<string>();
    // Publish pending extraction work only after the DB preflight succeeded. A transient
    // query failure must not leave the library locked behind jobs that never started.
    for (const filePath of jobs.keys()) {
      if (filePaths.has(filePath)) importProgress.update(filePath, 'waiting', { reason: 'archive' });
    }
    const interruptedFiles = new Set(
      [...incompleteImports.values()]
        .filter((entry) => !isMatchImportActive(entry.checksum))
        .map((entry) => normalizeDemoPath(entry.demoPath)),
    );
    for (const filePath of filePaths) {
      if (scanGeneration !== generation || controls.paused || !isDatabaseConnected() || isUpdateMaintenance()) {
        importProgress.settleWaiting('stopped');
        break;
      }
      let fingerprint: string | undefined;
      try {
        const job = jobs.get(filePath);
        if (job) {
          const latest = await getSettings();
          if (
            latest.analyze.autoAnalyzeFolders === false ||
            JSON.stringify(latest.folders) !== JSON.stringify(settings.folders) ||
            !latest.autoExtractDemosFromArchives?.includes(
              path.extname(job.archivePath).slice(1).toLowerCase() as ArchiveFormat,
            ) ||
            controls.paused ||
            scanGeneration !== generation ||
            isUpdateMaintenance()
          ) {
            importProgress.settleWaiting('disabled');
            break;
          }
          importProgress.update(filePath, 'waiting', { reason: 'extracting' });
          try {
            await inbox.extract(job);
          } catch (error) {
            importProgress.update(filePath, 'skipped', { reason: 'archive' });
            importProgress.update(job.archivePath, 'failed', { reason: 'archive', message: String(error) });
            continue;
          }
        }
        const stats = await fs.stat(filePath);
        if (!stats.isFile()) {
          continue;
        }
        fingerprint = getDemoFileFingerprint(stats);
        if (controls.suppressed[filePath] === fingerprint) {
          importProgress.update(filePath, 'skipped', { reason: 'cancelled' });
          continue;
        }
        const record = records.get(filePath);
        const running = analysesListener.getAnalyses();
        if (running.some((analysis) => normalizeDemoPath(analysis.demoPath) === filePath)) continue;
        // The database will only contain this checksum once insertion finishes. Do not run the
        // full framing check on another copy every five seconds in the meantime.
        if (
          record?.fingerprint === fingerprint &&
          record.checksum &&
          (queuedThisScan.has(record.checksum) || running.some((analysis) => analysis.demoChecksum === record.checksum))
        ) {
          importProgress.update(filePath, 'skipped', { reason: 'duplicate' });
          continue;
        }
        if (record?.fingerprint === fingerprint && record.checksum && controls.suppressedChecksums[record.checksum]) {
          importProgress.update(filePath, 'skipped', { reason: 'cancelled' });
          continue;
        }
        if (interruptedFiles.has(filePath)) {
          importProgress.update(filePath, 'failed', {
            reason: 'insertion',
            message: 'The previous save was interrupted. Retry this import explicitly to replace incomplete data.',
          });
          continue;
        }
        // Cache retries never need the original recording, and a successful backfill repairs an earlier cache failure.
        if (
          record?.reason === 'cache' &&
          record.checksum &&
          knownChecksums.has(record.checksum) &&
          !getDemoCacheFailures().has(filePath)
        ) {
          record.failed = false;
          record.reason = undefined;
          record.message = undefined;
          changed = true;
        }
        if (shouldSkipDemoImport(record, fingerprint, knownChecksums)) {
          if (reportedFingerprints.get(filePath) !== fingerprint) {
            beginProgressDiscovery();
            const cacheFailure = getDemoCacheFailures().get(filePath);
            importProgress.update(filePath, record?.failed || cacheFailure ? 'failed' : 'skipped', {
              reason: cacheFailure ? 'cache' : record?.failed ? (record.reason ?? 'analysis') : 'already-imported',
              message: cacheFailure?.message ?? record?.message,
            });
            reportedFingerprints.set(filePath, fingerprint);
          }
          continue;
        }
        const now = Date.now();
        if (!job && !readiness.isReady(filePath, fingerprint, now, stableForMs)) {
          const started = waitingSince.get(filePath) ?? now;
          waitingSince.set(filePath, started);
          if (!deferredFiles.has(filePath)) {
            if (reportedFingerprints.get(filePath) !== fingerprint) {
              beginProgressDiscovery();
              importProgress.update(filePath, 'waiting');
              reportedFingerprints.set(filePath, fingerprint);
            }
            if (now - started >= maximumBlockingWaitMs) {
              deferredFiles.add(filePath);
              importProgress.update(filePath, 'skipped', {
                reason: 'unstable',
                message: 'File is still changing; it will be checked again automatically.',
              });
            }
          }
          continue;
        }
        waitingSince.delete(filePath);
        deferredFiles.delete(filePath);
        beginProgressDiscovery();
        importProgress.update(filePath, 'pending', { reason: 'checking' });
        reportedFingerprints.set(filePath, fingerprint);
        if (!(await hasCompleteSource2Demo(filePath))) {
          const failure = { reason: 'incomplete', message: 'Recording is incomplete or is not a supported CS2 demo.' };
          records.set(filePath, { fingerprint, failed: true, ...failure });
          importProgress.update(filePath, 'failed', failure);
          changed = true;
          logger.log(`Waiting for a complete CS2 recording before importing ${filePath}`);
          continue;
        }
        const demo = await getDemoFromFilePath(filePath);
        // The file may have changed while its framing/header was read. Observe it again before enqueueing.
        if (getDemoFileFingerprint(await fs.stat(filePath)) !== fingerprint || scanGeneration !== generation) {
          importProgress.update(filePath, 'skipped', { reason: 'unstable' });
          continue;
        }
        if (controls.suppressedChecksums[demo.checksum]) {
          records.set(filePath, { fingerprint, checksum: demo.checksum, failed: false, reason: 'cancelled' });
          changed = true;
          importProgress.update(filePath, 'skipped', { reason: 'cancelled' });
          continue;
        }
        if (incompleteImports.has(demo.checksum) && !isMatchImportActive(demo.checksum)) {
          importProgress.update(filePath, 'failed', {
            reason: 'insertion',
            message: 'The previous save was interrupted. Retry this import explicitly to replace incomplete data.',
          });
          continue;
        }
        if (knownChecksums.has(demo.checksum)) {
          records.set(filePath, { fingerprint, checksum: demo.checksum, failed: false });
          changed = true;
          const cacheFailure = getDemoCacheFailures().get(filePath);
          importProgress.update(filePath, cacheFailure ? 'failed' : 'skipped', {
            reason: cacheFailure ? 'cache' : 'already-imported',
            message: cacheFailure?.message,
          });
          continue;
        }
        const queuedAnalysis = analysesListener
          .getAnalyses()
          .find((analysis) => analysis.demoChecksum === demo.checksum);
        if (queuedThisScan.has(demo.checksum) || queuedAnalysis) {
          records.set(filePath, { fingerprint, checksum: demo.checksum, failed: false });
          changed = true;
          // A manual request may have queued this same file while its framing was being checked.
          // Its active progress must not be overwritten by a duplicate-copy result.
          if (!queuedAnalysis || normalizeDemoPath(queuedAnalysis.demoPath) !== filePath) {
            importProgress.update(filePath, 'skipped', { reason: 'duplicate' });
          }
          continue;
        }
        // Honor a disabled switch even during a long scan of a large library.
        const currentSettings = await getSettings();
        if (
          currentSettings.analyze.autoAnalyzeFolders === false ||
          JSON.stringify(currentSettings.folders) !== JSON.stringify(settings.folders) ||
          (job &&
            !currentSettings.autoExtractDemosFromArchives?.includes(
              path.extname(job.archivePath).slice(1).toLowerCase() as ArchiveFormat,
            )) ||
          controls.paused ||
          controls.suppressed[filePath] === fingerprint ||
          controls.suppressedChecksums[demo.checksum] ||
          scanGeneration !== generation ||
          isUpdateMaintenance()
        ) {
          importProgress.update(filePath, 'skipped', { reason: 'disabled' });
          importProgress.settleWaiting('disabled');
          break;
        }
        queuedThisScan.add(demo.checksum);
        pending.set(demo.checksum, { filePath, fingerprint });
        // The existing queue owns concurrency and reports progress/errors in the Analyses page.
        // Position data is required for habits, regardless of the manual-analysis preference.
        void analysesListener
          .addDemosToAnalyses([demo], { analyzePositions: true, allowCorrupted: false, automatic: true })
          .catch((error: unknown) => {
            pending.delete(demo.checksum);
            importProgress.update(filePath, 'failed', {
              reason: 'analysis',
              message: error instanceof Error ? error.message : String(error),
            });
            logger.error('Unable to enqueue an automatic demo analysis');
            logger.error(error);
          });
      } catch (error) {
        if (fingerprint !== undefined) {
          const failure = { reason: 'unavailable', message: error instanceof Error ? error.message : String(error) };
          records.set(filePath, { fingerprint, failed: true, ...failure });
          importProgress.update(filePath, 'failed', failure);
          reportedFingerprints.set(filePath, fingerprint);
          changed = true;
        } else {
          waitingSince.delete(filePath);
          importProgress.update(filePath, 'failed', {
            reason: 'unavailable',
            message: error instanceof Error ? error.message : String(error),
          });
        }
        logger.warn(`Automatic import failed for ${filePath}; modify the file or analyze it manually to retry`);
        logger.error(error);
      }
    }
  } catch (error) {
    logger.error('Error scanning demo folders for automatic imports');
    logger.error(error);
  } finally {
    scanning = false;
    if (progressDiscoveryStarted) {
      importProgress.finishDiscovery();
    }
    if (initialDiscoveryPending) {
      initialDiscoveryPending = false;
      importProgress.finishDiscovery();
    }
    if (changed) {
      saveRecords();
    }
  }
}

export function startAutoImportDemoFolders() {
  if (interval !== undefined) {
    return;
  }
  if (isUpdateMaintenance() || !isDatabaseConnected()) {
    return;
  }
  foldersSignature = '';
  reportedFingerprints.clear();
  initialDiscoveryPending = true;
  importProgress.beginDiscovery();
  stopCompletionListener = analysesListener.onAnalysisCompleted((analysis) => {
    const attempt = pending.get(analysis.demoChecksum);
    if (attempt === undefined) {
      // A user may retry a failed automatic import through the existing manual Analyze action.
      const record = records.get(normalizeDemoPath(analysis.demoPath));
      if (record && analysis.status === AnalysisStatus.InsertSuccess && !analysis.cacheError) {
        record.failed = false;
        record.reason = undefined;
        record.message = undefined;
        record.checksum = analysis.demoChecksum;
        saveRecords();
      }
      return;
    }
    pending.delete(analysis.demoChecksum);
    records.set(attempt.filePath, {
      parserRevision,
      fingerprint: attempt.fingerprint,
      checksum: analysis.demoChecksum,
      failed:
        analysis.status !== AnalysisStatus.Cancelled &&
        (analysis.status !== AnalysisStatus.InsertSuccess || Boolean(analysis.cacheError)),
      reason:
        analysis.status === AnalysisStatus.Cancelled
          ? 'cancelled'
          : analysis.cacheError
            ? 'cache'
            : analysis.status === AnalysisStatus.InsertError
              ? 'insertion'
              : 'analysis',
      message:
        analysis.cacheError ??
        (analysis.status === AnalysisStatus.InsertSuccess ? undefined : analysis.output.slice(-1000)),
    });
    saveRecords();
  });
  interval = setInterval(() => {
    void scanFolders();
  }, scanIntervalMs);
  void scanFolders();
}

export function stopAutoImportDemoFolders() {
  clearInterval(interval);
  interval = undefined;
  generation += 1;
  readiness.clear();
  inbox.clear();
  importProgress.setZipOffer();
  waitingSince.clear();
  deferredFiles.clear();
  importProgress.settleWaiting('stopped');
  pending.clear();
  if (initialDiscoveryPending) {
    initialDiscoveryPending = false;
    importProgress.finishDiscovery();
  }
  stopCompletionListener?.();
  stopCompletionListener = undefined;
}

export function isAutoImportScanning() {
  return scanning;
}

/** Explicit retries work even with the automatic switch off; incomplete files still cannot be inserted. */
export async function retryFailedImports() {
  if (isUpdateMaintenance()) {
    throw new Error('Application update is in progress');
  }
  const failures = importProgress.snapshot().failures;
  if (failures.length === 0) {
    return;
  }
  importProgress.beginDiscovery();
  try {
    // Cache failures are regenerated from the inserted DB, even if the source demo was moved or deleted.
    try {
      await retryFailedDemoCaches();
    } catch (error) {
      logger.error('Unable to retry one or more local demo caches');
      logger.error(error);
    }
    if (failures.some(({ reason }) => reason === 'archive')) {
      inbox.retry();
      await scanFolders();
    }
    for (const { filePath, reason } of failures) {
      if (reason === 'archive') continue;
      if (reason === 'cache') continue;
      try {
        // Failures can outlive the folder that produced them. A bulk retry should never
        // reopen a recording outside the user's current library or restore a cancelled copy.
        if (!configuredDemo(filePath, (await getSettings()).folders)) {
          importProgress.update(filePath, 'skipped', { reason: 'folder-removed' });
          continue;
        }
        if (
          analysesListener
            .getAnalyses()
            .some((analysis) => normalizeDemoPath(analysis.demoPath) === normalizeDemoPath(filePath))
        ) {
          continue;
        }
        importProgress.update(filePath, 'pending');
        const fingerprint = getDemoFileFingerprint(await fs.stat(filePath));
        if (!(await hasCompleteSource2Demo(filePath))) {
          importProgress.update(filePath, 'failed', {
            reason: 'incomplete',
            message: 'Recording is incomplete or is not a supported CS2 demo.',
          });
          continue;
        }
        const demo = await getDemoFromFilePath(filePath);
        if (getDemoFileFingerprint(await fs.stat(filePath)) !== fingerprint) {
          importProgress.update(filePath, 'skipped', { reason: 'unstable' });
          continue;
        }
        if (!configuredDemo(filePath, (await getSettings()).folders)) {
          importProgress.update(filePath, 'skipped', { reason: 'folder-removed' });
          continue;
        }
        const controls = await getImportQueueControl();
        if (
          controls.suppressedChecksums[demo.checksum] ||
          controls.suppressed[normalizeDemoPath(filePath)] === fingerprint
        ) {
          importProgress.update(filePath, 'skipped', { reason: 'cancelled' });
          continue;
        }
        const queuedAnalysis = analysesListener
          .getAnalyses()
          .find((analysis) => analysis.demoChecksum === demo.checksum);
        if (queuedAnalysis) {
          if (normalizeDemoPath(queuedAnalysis.demoPath) !== normalizeDemoPath(filePath)) {
            importProgress.update(filePath, 'skipped', { reason: 'duplicate' });
          }
          continue;
        }
        pending.set(demo.checksum, { filePath, fingerprint });
        reportedFingerprints.set(filePath, fingerprint);
        void analysesListener
          .addDemosToAnalyses([demo], { analyzePositions: true, allowCorrupted: false })
          .catch((error: unknown) => {
            pending.delete(demo.checksum);
            importProgress.update(filePath, 'failed', {
              reason: 'analysis',
              message: error instanceof Error ? error.message : String(error),
            });
          });
      } catch (error) {
        importProgress.update(filePath, 'failed', {
          reason: 'unavailable',
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
  } finally {
    importProgress.finishDiscovery();
  }
}

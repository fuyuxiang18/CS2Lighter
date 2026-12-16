import React, { useState, type ReactNode } from 'react';
import { Trans, useLingui } from '@lingui/react/macro';
import type { ImportFileProgress, ImportFileStatus, ImportProgress } from 'csdm/common/types/import-progress';
import { getImportWorkload } from 'csdm/common/import-workload';
import { RendererClientMessageName } from 'csdm/server/messages/renderer-client-message-name';
import { Button } from 'csdm/ui/components/buttons/button';
import { useWebSocketClient } from 'csdm/ui/hooks/use-web-socket-client';
import { useSettingsOverlay } from 'csdm/ui/settings/use-settings-overlay';
import { SettingsCategory } from 'csdm/ui/settings/settings-category';
import { ZipImportOffer } from 'csdm/ui/settings/folders/demo-archive-extraction-settings';
import { useImportProgress } from './import-progress-provider';
import { ImportFileAction, ImportQueueControls } from './import-queue-controls';

function filename(filePath: string) {
  return filePath.split(/[\\/]/).pop();
}

function useStageLabel() {
  const { t } = useLingui();
  const labels: Record<ImportFileStatus, string> = {
    waiting: t`Waiting for file to finish writing`,
    pending: t`Queued`,
    analyzing: t`Parsing demo`,
    inserting: t`Saving match data`,
    caching: t`Generating demo cache`,
    profiling: t`Building your profile`,
    completed: t`Ready`,
    failed: t`Failed`,
    skipped: t`Skipped`,
  };
  return (file: ImportFileProgress) => {
    if (file.reason === 'checking') return t`Checking demo`;
    if (file.reason === 'archive') return t`Waiting to extract`;
    if (file.reason === 'extracting') return t`Extracting`;
    return labels[file.status];
  };
}

function ImportMeter({ progress }: { progress: ImportProgress }) {
  const { t } = useLingui();
  const label = useStageLabel();
  const { total, settled, percent } = getImportWorkload(progress);
  const file = progress.currentFiles[0];
  const checking = progress.checkingArchives ?? 0;
  return (
    <div className="min-w-0 flex-1">
      <div className="flex min-w-0 flex-wrap items-center gap-x-12 gap-y-4">
        <span className="text-body-strong tabular-nums" role="status">
          {progress.queuePaused ? (
            <Trans>Queue paused</Trans>
          ) : total > 0 ? (
            <Trans>
              {settled} / {total} processed
            </Trans>
          ) : checking > 0 ? (
            <Trans>Checking {checking} archives</Trans>
          ) : progress.isBlocking ? (
            <Trans>Finding demo files…</Trans>
          ) : progress.failures.length ? (
            <Trans>Files need attention</Trans>
          ) : (
            <Trans>Local library ready</Trans>
          )}
        </span>
        {file && (
          <span className="min-w-0 flex-1 truncate text-gray-700" title={file.filePath}>
            {label(file)} · {filename(file.filePath)}
          </span>
        )}
        {total > 0 && <span className="ml-auto text-body-strong text-accent tabular-nums">{percent}%</span>}
      </div>
      {total > 0 && (
        <div
          role="progressbar"
          aria-label={t`Demo import progress`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          className="mt-8 h-4 overflow-hidden rounded-full bg-gray-300"
        >
          <div className="h-full rounded-full bg-accent transition-all" style={{ width: percent + '%' }} />
        </div>
      )}
    </div>
  );
}

export function ImportProgressGate({ children }: { children: ReactNode }) {
  const { progress, failed, refresh } = useImportProgress();
  const { openSettings } = useSettingsOverlay();
  const [hidden, setHidden] = useState('');
  const running = progress && (progress.isBlocking || progress.queuePaused || Boolean(progress.checkingArchives));
  const attention = progress && progress.failures.length > 0 && progress.batchId !== hidden;
  return (
    <>
      {failed && (
        <div role="alert" className="flex flex-wrap items-center gap-12 border-b border-gray-300 p-12">
          <Trans>Import status unavailable</Trans>
          <Button onClick={refresh}>
            <Trans>Retry connection</Trans>
          </Button>
        </div>
      )}
      {progress?.zipOffer && !progress.queuePaused && <ZipImportOffer offer={progress.zipOffer} dismissible={true} />}
      {progress && (running || attention) && (
        <div className="flex shrink-0 flex-wrap items-center gap-12 border-b border-gray-300 bg-gray-100 px-16 py-12 text-gray-900">
          <ImportMeter progress={progress} />
          {running && <ImportQueueControls compact={true} />}
          <Button onClick={() => openSettings(SettingsCategory.Folders)}>
            <Trans>View queue</Trans>
          </Button>
          {!running && (
            <Button onClick={() => setHidden(progress.batchId)}>
              <Trans>Dismiss</Trans>
            </Button>
          )}
        </div>
      )}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
    </>
  );
}

function ImportFailures({ progress }: { progress: ImportProgress }) {
  const { t } = useLingui();
  const client = useWebSocketClient();
  const [retrying, setRetrying] = useState(false);
  const [retryFailed, setRetryFailed] = useState(false);
  const reasonLabels: Record<string, string> = {
    incomplete: t`This recording is incomplete or is not a supported CS2 demo.`,
    unstable: t`This file is still changing. It will be checked again automatically.`,
    analysis: t`The demo could not be parsed. Check the file and retry.`,
    insertion: t`The parsed match could not be saved. Check the database and retry.`,
    cache: t`The demo cache could not be generated. Check the cache folder and retry.`,
    unavailable: t`The file could not be read. Check that the folder is available.`,
    archive: t`Check archive integrity, write permissions and free disk space.`,
  };
  const retry = async () => {
    setRetrying(true);
    setRetryFailed(false);
    try {
      await client.send({ name: RendererClientMessageName.RetryFailedImports });
    } catch (error) {
      logger.error(error);
      setRetryFailed(true);
    } finally {
      setRetrying(false);
    }
  };
  return (
    <div className="flex flex-col gap-8">
      {progress.failures.map((failure) => (
        <div key={failure.filePath} className="rounded-8 border border-gray-300 p-12">
          <p className="text-body-strong break-all select-text">{failure.filePath}</p>
          <p className="mt-4 text-orange-500">{reasonLabels[failure.reason] ?? t`This demo could not be imported.`}</p>
          {failure.message && (
            <details className="mt-8 text-caption text-gray-700">
              <summary className="cursor-pointer">
                <Trans>Technical details</Trans>
              </summary>
              <p className="mt-4 break-all select-text">{failure.message}</p>
            </details>
          )}
        </div>
      ))}
      {!progress.isBlocking &&
        !progress.queuePaused &&
        progress.failures.some(({ reason }) => reason !== 'unstable') && (
          <div>
            <Button isDisabled={retrying} onClick={retry}>
              <Trans>Retry files needing attention</Trans>
            </Button>
          </div>
        )}
      {retryFailed && (
        <p role="alert" className="text-red-500">
          <Trans>Retry could not start. Check the folders and try again.</Trans>
        </p>
      )}
    </div>
  );
}

export function ImportProgressDetails({ progress }: { progress: ImportProgress }) {
  const label = useStageLabel();
  const { completed, failed, skipped, pending } = progress;
  return (
    <section className="flex min-w-0 flex-col gap-12 rounded-12 border border-gray-300 bg-gray-100 p-16 text-gray-900">
      <ImportMeter progress={progress} />
      <div className="flex flex-wrap items-center justify-between gap-8">
        <span className="text-caption text-gray-700">
          <Trans>
            {completed} ready · {pending} queued · {skipped} skipped · {failed} failed
          </Trans>
        </span>
        <ImportQueueControls />
      </div>
      {progress.currentFiles.length > 0 && (
        <ul className="overflow-y-auto" style={{ maxHeight: '32vh' }}>
          {progress.currentFiles.map((file) => (
            <li key={file.filePath} className="flex flex-wrap items-center gap-8 border-t border-gray-300 py-8">
              <span className="text-accent">{label(file)}</span>
              <span className="min-w-0 flex-1 truncate select-text" title={file.filePath}>
                {filename(file.filePath)}
              </span>
              <ImportFileAction file={file} />
            </li>
          ))}
        </ul>
      )}
      {progress.failures.length > 0 && <ImportFailures progress={progress} />}
    </section>
  );
}

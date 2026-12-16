import React, { useState } from 'react';
import { Trans } from '@lingui/react/macro';
import type { ControlImportQueuePayload, ImportFileProgress } from 'csdm/common/types/import-progress';
import { RendererClientMessageName } from 'csdm/server/messages/renderer-client-message-name';
import { Button } from 'csdm/ui/components/buttons/button';
import { useWebSocketClient } from 'csdm/ui/hooks/use-web-socket-client';
import { useImportProgress } from './import-progress-provider';

function useQueueControl() {
  const { refresh } = useImportProgress();
  const client = useWebSocketClient();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const act = async (action: ControlImportQueuePayload['action'], checksums?: string[]) => {
    setBusy(true);
    setFailed(false);
    try {
      await client.send({ name: RendererClientMessageName.ControlImportQueue, payload: { action, checksums } });
      refresh();
    } catch (error) {
      logger.error(error);
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return { busy, act, failed };
}

function ControlFailure() {
  return (
    <span role="alert" className="text-red-500">
      <Trans>Could not change the queue. Please retry.</Trans>
    </span>
  );
}

export function ImportFileAction({ file }: { file: ImportFileProgress }) {
  const { busy, act, failed } = useQueueControl();
  const checksum = file.checksum;
  if (!checksum || (file.status !== 'pending' && file.status !== 'analyzing')) return null;
  const pending = file.status === 'pending';
  return (
    <>
      <Button isDisabled={busy} onClick={() => act(pending ? 'remove-pending' : 'cancel-active', [checksum])}>
        {pending ? <Trans>Remove from queue</Trans> : <Trans>Cancel parsing</Trans>}
      </Button>
      {failed && <ControlFailure />}
    </>
  );
}

export function ImportQueueControls({ compact = false }: { compact?: boolean }) {
  const { progress } = useImportProgress();
  const { busy, act, failed } = useQueueControl();
  if (!progress) return null;
  return (
    <div className="flex flex-wrap items-center gap-8">
      <Button isDisabled={busy} onClick={() => act(progress.queuePaused ? 'resume' : 'pause')}>
        {progress.queuePaused ? <Trans>Resume queue</Trans> : <Trans>Pause queue</Trans>}
      </Button>
      {!compact && progress.analyzing > 0 && (
        <Button isDisabled={busy} onClick={() => act('cancel-active')}>
          <Trans>Cancel current parsing</Trans>
        </Button>
      )}
      {!compact && progress.caching > 0 && (
        <Button isDisabled={busy} onClick={() => act('cancel-cache')}>
          <Trans>Cancel cache generation</Trans>
        </Button>
      )}
      {!compact && progress.currentFiles.some((file) => file.status === 'pending' && file.checksum) && (
        <Button isDisabled={busy} onClick={() => act('remove-pending')}>
          <Trans>Remove queued analyses</Trans>
        </Button>
      )}
      {failed && <ControlFailure />}
    </div>
  );
}

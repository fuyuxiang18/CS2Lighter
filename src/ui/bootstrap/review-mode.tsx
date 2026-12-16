import React, { useEffect, useEffectEvent, useState, type ReactElement } from 'react';
import { Trans } from '@lingui/react/macro';
import { ArgumentName } from 'csdm/common/argument/argument-name';
import { DirectReview } from 'csdm/ui/direct-review/direct-review';
import { useSettings } from 'csdm/ui/settings/use-settings';
import { useUpdateSettings } from 'csdm/ui/settings/use-update-settings';
import { useLocale } from 'csdm/ui/settings/ui/use-locale';
import { useDialog } from 'csdm/ui/components/dialogs/use-dialog';
import { ConfirmDialog } from 'csdm/ui/dialogs/confirm-dialog';
import { useShowToast } from 'csdm/ui/components/toasts/use-show-toast';
import { useWebSocketClient } from 'csdm/ui/hooks/use-web-socket-client';
import { RendererClientMessageName } from 'csdm/server/messages/renderer-client-message-name';
import { useArgument } from './use-argument';
import { useArgumentsContext } from './use-arguments-context';
import { StartPath } from 'csdm/common/argument/start-path';

export function ReviewMode({ children }: { children: ReactElement }) {
  const startPath = useArgument(ArgumentName.StartPath);
  const externalDemo = useArgument(ArgumentName.DemoPath);
  const { setStartPath, clearArguments } = useArgumentsContext();
  const [full, setFull] = useState(() => !window.csdm.isWindows);
  const settings = useSettings();
  const updateSettings = useUpdateSettings();
  const locale = useLocale();
  const { showDialog } = useDialog();
  const showToast = useShowToast();
  const bridge = window.csdm.directReview;
  const openFull = async (destination?: string) => {
    try {
      if (!(await bridge.databaseAvailable())) {
        showToast({
          type: 'warning',
          content: (
            <Trans>The full library folder is unavailable. Direct review can still read your original demos.</Trans>
          ),
        });
        return;
      }
      await bridge.release();
      if (destination) setStartPath(destination);
      setFull(true);
    } catch {
      showToast({ type: 'error', content: <Trans>Could not open the full library.</Trans> });
    }
  };
  const confirmFull = (destination?: string) => {
    showDialog(
      <ConfirmDialog title={<Trans>Open full analysis?</Trans>} onConfirm={() => void openFull(destination)}>
        <div className="flex flex-col gap-8 text-wrap">
          <p>
            <Trans>
              Full analysis starts the database for heatmaps, detailed reviews and recording. It may automatically
              import folders configured in the full library.
            </Trans>
          </p>
          <p>
            <Trans>Folders added in direct review stay separate. The next normal launch opens direct review.</Trans>
          </p>
        </div>
      </ConfirmDialog>,
    );
  };
  const onSettings = useEffectEvent(() => confirmFull(StartPath.Settings));
  const handleStartup = useEffectEvent(() => {
    if (startPath && !externalDemo) {
      clearArguments();
      confirmFull(startPath);
    }
  });
  useEffect(() => {
    if (full) return;
    const timer = window.setTimeout(handleStartup, 0);
    const unsubscribe = window.csdm.onOpenSettings(() => onSettings());
    return () => {
      window.clearTimeout(timer);
      unsubscribe();
    };
  }, [full]);
  if (full) return children;
  return (
    <DirectReview
      initialDemo={externalDemo}
      folders={settings.directFolders ?? settings.folders}
      onFoldersChange={async (directFolders) => updateSettings({ directFolders }, { preserveSourceArray: true })}
      onPickFolders={async () => {
        const { canceled, filePaths } = await window.csdm.showOpenDialog({
          properties: ['openDirectory', 'multiSelections'],
        });
        return canceled ? [] : filePaths;
      }}
      locale={locale}
      onLocaleChange={async (next) => {
        await updateSettings({ ui: { locale: next } });
        window.csdm.localeChanged(next);
      }}
      scan={bridge.scan}
      read={bridge.read}
      replay={bridge.replay}
      clearCache={bridge.clearCache}
      cancel={bridge.cancel}
      onOpenFull={() => confirmFull()}
    />
  );
}

export function ReturnToDirectReview({ disabled }: { disabled: boolean }) {
  const [leaving, setLeaving] = useState(false);
  const client = useWebSocketClient();
  const showToast = useShowToast();
  if (!window.csdm.isWindows) return null;
  const leave = async () => {
    if (leaving || disabled) return;
    setLeaving(true);
    try {
      if (await client.send({ name: RendererClientMessageName.LeaveFullLibrary })) {
        await window.csdm.clearStartupArguments();
        window.csdm.reloadWindow();
        return;
      }
      showToast({
        type: 'warning',
        content: <Trans>Finish or pause active tasks before switching to direct review.</Trans>,
      });
    } catch {
      showToast({ type: 'error', content: <Trans>Could not close the full library. Try again.</Trans> });
    }
    setLeaving(false);
  };
  return (
    <button
      type="button"
      disabled={disabled || leaving}
      onClick={() => void leave()}
      className="flex min-h-40 w-full cursor-pointer items-center gap-10 rounded-8 border border-gray-300 px-12 py-8 text-gray-800 hover:bg-gray-200 disabled:opacity-50"
    >
      <svg viewBox="0 0 24 24" aria-hidden="true" className="size-20 shrink-0">
        <path
          d="M10 8 16 12 10 16Z M4 4H20V20H4Z"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinejoin="round"
        />
      </svg>
      <Trans>Direct review</Trans>
    </button>
  );
}

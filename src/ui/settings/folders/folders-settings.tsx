import React from 'react';
import { Trans } from '@lingui/react/macro';
import { SettingsView } from 'csdm/ui/settings/settings-view';
import { useImportProgress } from 'csdm/ui/imports/import-progress-provider';
import { ImportProgressDetails } from 'csdm/ui/imports/import-progress-gate';
import { DemoCacheLocation } from 'csdm/ui/imports/demo-cache-location';
import { FoldersList } from './folders-list';
import { useFolders } from './use-folders';
import { AddFolderButton } from './add-folder-button';
import { DemoArchiveExtractionSettings, ZipImportOffer } from './demo-archive-extraction-settings';
import { AutomaticFolderAnalysis } from './automatic-folder-analysis';
import { MaxConcurrentAnalysesSelect } from '../analyze/max-concurrent-analyses-select';
import { ToggleAnalyzePositions } from '../analyze/toggle-analyze-positions';

export function FoldersSettings() {
  const { progress } = useImportProgress();
  const folders = useFolders();
  return (
    <SettingsView>
      <div className="flex flex-col gap-16">
        <div className="flex flex-wrap items-center justify-between gap-12">
          <h2 className="text-subtitle">
            {folders.length === 0 ? <Trans>Where are your demos saved?</Trans> : <Trans>Demo folders</Trans>}
          </h2>
          <AddFolderButton />
        </div>
        {folders.length === 0 && (
          <div className="rounded-12 border border-gray-300 bg-gray-100 p-16">
            <p className="text-body-strong">
              <Trans>Select one or more download folders from Perfect World or Steam.</Trans>
            </p>
            <p className="mt-8 text-gray-700">
              <Trans>After the first import, enter your in-game name to find your matches.</Trans>
            </p>
          </div>
        )}
        {progress?.zipOffer && <ZipImportOffer offer={progress.zipOffer} />}
        {progress &&
          (folders.length > 0 || progress.isBlocking || progress.queuePaused || progress.failures.length > 0) && (
            <ImportProgressDetails progress={progress} />
          )}
        {folders.length > 0 && <FoldersList />}
        <AutomaticFolderAnalysis />
        <DemoArchiveExtractionSettings />
        <details className="rounded-12 border border-gray-300 p-12">
          <summary className="cursor-pointer text-body-strong">
            <Trans>Analysis performance and storage</Trans>
          </summary>
          <div className="mt-12 flex flex-col gap-12">
            <MaxConcurrentAnalysesSelect />
            <ToggleAnalyzePositions />
            <DemoCacheLocation directory={progress?.cacheDirectory ?? null} />
          </div>
        </details>
      </div>
    </SettingsView>
  );
}

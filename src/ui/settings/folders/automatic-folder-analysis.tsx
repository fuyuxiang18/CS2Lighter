import React from 'react';
import { Trans } from '@lingui/react/macro';
import { Switch } from 'csdm/ui/components/inputs/switch';
import { SettingsEntry } from 'csdm/ui/settings/settings-entry';
import { useAnalyzeSettings } from 'csdm/ui/settings/analyze/use-analyze-settings';
import { useUpdateSettings } from 'csdm/ui/settings/use-update-settings';

export function AutomaticFolderAnalysis() {
  const { autoAnalyzeFolders } = useAnalyzeSettings();
  const updateSettings = useUpdateSettings();

  return (
    <SettingsEntry
      title={<Trans>Automatically analyze demos in these folders</Trans>}
      description={
        <span className="text-caption text-gray-700">
          <Trans>Import new recordings after downloads finish. Skip matches already in your library.</Trans>
        </span>
      }
      interactiveComponent={
        <Switch
          isChecked={autoAnalyzeFolders !== false}
          onChange={async (isChecked: boolean) => {
            await updateSettings({ analyze: { autoAnalyzeFolders: isChecked } });
          }}
        />
      }
    />
  );
}

import React from 'react';
import { Trans, useLingui } from '@lingui/react/macro';
import { UpdateIcon } from 'csdm/ui/icons/update-icon';
import { Tooltip } from 'csdm/ui/components/tooltip';
import { useAppUpdate } from 'csdm/ui/hooks/use-app-update';
import { useDialog } from 'csdm/ui/components/dialogs/use-dialog';
import { Dialog, DialogContent, DialogFooter } from 'csdm/ui/dialogs/dialog';
import { Button } from 'csdm/ui/components/buttons/button';
import { AppUpdates } from 'csdm/ui/settings/about/app-updates';

export function UpdateAvailableButton() {
  const update = useAppUpdate();
  const { t } = useLingui();
  const { showDialog, hideDialog } = useDialog();
  if (update.status === 'unavailable') {
    return null;
  }

  return (
    <div className="no-drag">
      <Tooltip content={<Trans>Application updates</Trans>} placement="bottom" delay={0}>
        <button
          aria-label={t`Application updates`}
          className={
            update.version ? 'flex text-green-600 hover:text-green-700' : 'flex text-gray-600 hover:text-gray-900'
          }
          onClick={() =>
            showDialog(
              <Dialog>
                <DialogContent>
                  <AppUpdates />
                </DialogContent>
                <DialogFooter>
                  <Button onClick={hideDialog}>
                    <Trans>Close</Trans>
                  </Button>
                </DialogFooter>
              </Dialog>,
            )
          }
        >
          <UpdateIcon className="w-20" />
        </button>
      </Tooltip>
    </div>
  );
}

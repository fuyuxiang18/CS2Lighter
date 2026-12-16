import React, { useState } from 'react';
import { Trans } from '@lingui/react/macro';
import { Switch } from 'csdm/ui/components/inputs/switch';
import { Button, ButtonVariant } from 'csdm/ui/components/buttons/button';
import { uniqueArray } from 'csdm/common/array/unique-array';
import { ArchiveFormat, supportedArchiveFormats } from 'csdm/common/types/archive-format';
import { useSettings } from 'csdm/ui/settings/use-settings';
import { useUpdateSettings } from 'csdm/ui/settings/use-update-settings';

function useArchiveFormat(format: ArchiveFormat) {
  const { autoExtractDemosFromArchives: formats } = useSettings();
  const updateSettings = useUpdateSettings();
  const isChecked = formats.includes(format);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const onChange = async (checked: boolean) => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    const next = checked ? uniqueArray([...formats, format]) : formats.filter((value) => value !== format);
    try {
      await updateSettings({ autoExtractDemosFromArchives: next }, { preserveSourceArray: true });
    } catch (error) {
      logger.error(error);
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return { isChecked, onChange, busy, failed };
}

function ArchiveFormatSwitch({ format }: { format: ArchiveFormat }) {
  const { isChecked, onChange, failed } = useArchiveFormat(format);
  const id = 'archive-format-' + format;
  return (
    <div className="flex items-center gap-x-8">
      <Switch id={id} isChecked={isChecked} onChange={onChange} />
      <label htmlFor={id} className="cursor-pointer text-body-strong">
        {'.' + format}
      </label>
      {failed && (
        <span role="alert" className="text-red-500">
          <Trans>Could not save settings</Trans>
        </span>
      )}
    </div>
  );
}

type OfferProps = {
  offer: { count: number; bytes: number };
  dismissible?: boolean;
};

export function ZipImportOffer({ offer: { count, bytes }, dismissible = false }: OfferProps) {
  const { isChecked, onChange, busy, failed } = useArchiveFormat(ArchiveFormat.Zip);
  const [hidden, setHidden] = useState('');
  const key = count + '-' + bytes;
  if (isChecked || hidden === key) return null;
  const size = Math.ceil(bytes / 1024 ** 2);
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-8 border-b border-gray-300 bg-gray-100 px-16 py-12">
      <div className="min-w-0 flex-1">
        <p className="text-body-strong text-gray-900">
          <Trans>
            {count} demos in ZIP files · {size} MiB to extract
          </Trans>
        </p>
        <p className="mt-4 text-caption text-gray-700">
          <Trans>Save .dem files next to each ZIP and keep the originals.</Trans>
        </p>
      </div>
      <Button isDisabled={busy} variant={ButtonVariant.Primary} onClick={() => onChange(true)}>
        <Trans>Enable ZIP auto-import</Trans>
      </Button>
      {dismissible && (
        <Button onClick={() => setHidden(key)}>
          <Trans>Later</Trans>
        </Button>
      )}
      {failed && (
        <span role="alert" className="text-red-500">
          <Trans>Could not save settings</Trans>
        </span>
      )}
    </div>
  );
}

export function DemoArchiveExtractionSettings() {
  return (
    <div className="flex flex-col gap-y-8">
      <p className="text-body-strong">
        <Trans>Automatic demo extraction from archives</Trans>
      </p>
      <p className="text-caption text-gray-700">
        <Trans>Keep the archive and save each .dem in the same folder. Existing files are skipped.</Trans>
      </p>
      <div className="mt-4 flex flex-wrap items-center gap-16">
        {supportedArchiveFormats.map((format) => (
          <ArchiveFormatSwitch key={format} format={format} />
        ))}
      </div>
    </div>
  );
}

import React, { useState } from 'react';
import { Trans, useLingui } from '@lingui/react/macro';
import type { DirectFile, DirectFolder, DirectLibrary, DirectReviewProps } from 'csdm/common/types/direct-review';
import { SyncIcon } from 'csdm/ui/icons/sync-icon';
import { CheckCircleIcon } from 'csdm/ui/icons/check-circle-icon';
import { FolderIcon } from 'csdm/ui/icons/folder-icon';
import { ReviewButton } from 'csdm/ui/habits/review-button';
import { fileLocation, fileName, type OpenFile } from './direct-session';

function bytes(value: number) {
  if (value < 1000) return `${value} B`;
  if (value < 1_000_000) return `${(value / 1_000).toFixed(1)} KB`;
  return `${(value / 1_000_000).toFixed(1)} MB`;
}

type Props = {
  folders: DirectFolder[];
  locale: DirectReviewProps['locale'];
  library: DirectLibrary;
  opened: OpenFile[];
  selected: string[];
  current: string;
  busy: boolean;
  add: () => void;
  save: (folders: DirectFolder[]) => void;
  refresh: () => void;
  select: (ids: string[]) => void;
  open: (files: DirectFile[], cachedOnly?: boolean) => void;
  clear: () => void;
};

export function DirectLibraryPanel({
  folders,
  locale,
  library,
  opened,
  selected,
  current,
  busy,
  add,
  save,
  refresh,
  select,
  open,
  clear,
}: Props) {
  const { t } = useLingui();
  const [query, setQuery] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [pageIndex, setPageIndex] = useState(0);
  const search = query.trim().toLowerCase();
  const loaded = new Map(opened.map(({ file, result }) => [file.id, result.summary.mapName]));
  const matching = library.files.filter(
    (file) =>
      !search ||
      fileLocation(file).toLowerCase().includes(search) ||
      loaded.get(file.id)?.toLowerCase().includes(search),
  );
  // Limit rendered rows even for large archives. Selection is kept across page changes.
  const pageSize = 80;
  const pages = Math.ceil(matching.length / pageSize);
  const page = Math.min(pageIndex, Math.max(0, pages - 1));
  const files = matching.slice(page * pageSize, (page + 1) * pageSize);
  const selectedIds = new Set(selected);
  const selectedFiles = library.files.filter((file) => selectedIds.has(file.id));
  const all = files.length > 0 && files.every((file) => selectedIds.has(file.id));
  const issues = library.issues.length;
  const count = selectedFiles.length;
  const restorable = matching.filter((file) => file.cached && !loaded.has(file.id));
  const remaining = restorable.length;
  const format = new Intl.DateTimeFormat(locale, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  return (
    <aside className="flex h-full w-1/4 min-w-0 shrink-0 flex-col gap-12 overflow-y-auto border-r border-gray-300 bg-gray-100 py-16">
      <div className="flex flex-wrap items-center justify-between gap-8 px-16">
        <h2 className="flex items-center gap-8 text-body-strong">
          <FolderIcon className="size-16 text-accent" />
          <Trans>Local demos</Trans>
          <span className="text-caption text-gray-700">{library.files.length}</span>
        </h2>
        <div className="flex items-center gap-12">
          <button
            type="button"
            disabled={busy}
            onClick={refresh}
            title={t`Refresh`}
            aria-label={t`Refresh`}
            className="text-gray-700 hover:text-accent disabled:opacity-50"
          >
            <SyncIcon className="size-16" />
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={add}
            className="text-body-strong text-accent disabled:opacity-50"
          >
            <Trans>Add folders</Trans>
          </button>
        </div>
      </div>
      {folders.length > 0 && (
        <details className="mx-16 max-h-1/3 overflow-auto rounded-8 border border-gray-300 bg-gray-50 text-caption">
          <summary className="cursor-pointer px-12 py-8 text-gray-800">
            <Trans>Manage folders</Trans> · {folders.length}
          </summary>
          {folders.map((folder, index) => (
            <div key={folder.path} className="flex flex-col gap-8 border-t border-gray-300 p-12">
              <span title={folder.path} className="selectable break-all">
                {folder.path}
              </span>
              <div className="flex flex-wrap items-center justify-between gap-8">
                <label className="flex cursor-pointer items-center gap-4">
                  <input
                    type="checkbox"
                    checked={folder.includeSubFolders}
                    disabled={busy}
                    onChange={() =>
                      save(
                        folders.map((item, n) =>
                          n === index ? { ...item, includeSubFolders: !item.includeSubFolders } : item,
                        ),
                      )
                    }
                    className="accent-accent"
                  />
                  <Trans>Include subfolders</Trans>
                </label>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => save(folders.filter((_, n) => n !== index))}
                  className="text-red-600"
                >
                  <Trans>Remove folder</Trans>
                </button>
              </div>
            </div>
          ))}
        </details>
      )}
      {issues > 0 && (
        <details className="mx-16 max-h-1/4 overflow-auto text-caption text-orange-600">
          <summary className="cursor-pointer">
            <Trans>Could not scan {issues} paths</Trans>
          </summary>
          {library.issues.map((path, index) => (
            <div className="mt-4 selectable break-all" key={index}>
              {path}
            </div>
          ))}
        </details>
      )}
      {library.files.length > 0 && (
        <div className="flex flex-col gap-8 px-16">
          <input
            type="search"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setPageIndex(0);
            }}
            aria-label={t`Find a demo`}
            placeholder={t`Find a demo`}
            className="w-full rounded-8 border border-gray-300 bg-gray-50 px-12 py-8 text-body"
          />
          <div className="flex flex-wrap items-center justify-between gap-4 text-caption text-gray-700">
            <label className="flex cursor-pointer items-center gap-8">
              <input
                type="checkbox"
                className="accent-accent"
                checked={all}
                disabled={busy || files.length === 0}
                onChange={() => {
                  const visible = new Set(files.map((file) => file.id));
                  select(all ? selected.filter((id) => !visible.has(id)) : [...new Set([...selected, ...visible])]);
                }}
              />
              <Trans>Select visible</Trans> · {files.length}
            </label>
            {count > 0 && (
              <button type="button" disabled={busy} onClick={() => select([])} className="text-accent">
                <Trans>Clear selection</Trans>
              </button>
            )}
          </div>
        </div>
      )}
      <div key={page} className="min-h-0 flex-1 overflow-y-auto px-8">
        {files.map((file) => {
          const name = fileName(file);
          const checked = selectedIds.has(file.id);
          const map = loaded.get(file.id);
          return (
            <div
              key={file.id}
              className={`mb-4 flex items-center gap-8 rounded-8 border px-8 ${file.id === current ? 'border-accent-muted bg-accent-soft' : 'border-transparent hover:bg-gray-50'}`}
            >
              <input
                type="checkbox"
                aria-label={t`Select ${name}`}
                className="shrink-0 cursor-pointer accent-accent"
                disabled={busy}
                checked={checked}
                onChange={() => select(checked ? selected.filter((id) => id !== file.id) : [...selected, file.id])}
              />
              <button
                type="button"
                onClick={() => open([file])}
                disabled={busy}
                title={fileLocation(file)}
                aria-pressed={file.id === current}
                className="flex min-w-0 flex-1 flex-col gap-4 py-8 text-left"
              >
                <span className="flex w-full items-center gap-4 text-body-strong">
                  {map && <CheckCircleIcon className="size-12 shrink-0 text-accent" aria-label={t`Opened`} />}
                  <span className="min-w-0 truncate">{map ? map.replace(/^de_/, '').toUpperCase() : name}</span>
                </span>
                {map && <span className="max-w-full truncate text-caption text-gray-700">{name}</span>}
                <span className="flex w-full flex-wrap items-center gap-x-8 gap-y-4 text-caption text-gray-700 tabular-nums">
                  <span className="font-semibold text-accent">{file.entry ? 'ZIP' : 'DEM'}</span>
                  {file.cached && !map && (
                    <span className="text-accent">
                      <Trans>Saved</Trans>
                    </span>
                  )}
                  <time title={t`File modified`}>{format.format(file.modified)}</time>
                  <span title={t`Demo size before compression`}>{bytes(file.size)}</span>
                </span>
              </button>
            </div>
          );
        })}
        {files.length === 0 && search && (
          <p className="p-12 text-caption text-gray-700">
            <Trans>No matching files</Trans>
          </p>
        )}
      </div>
      {pages > 1 && (
        <div className="flex flex-wrap items-center justify-between gap-4 px-16 text-caption text-gray-700">
          <button
            type="button"
            disabled={page === 0}
            className="text-accent disabled:text-gray-600"
            onClick={() => setPageIndex(page - 1)}
          >
            <Trans>Previous</Trans>
          </button>
          <span className="tabular-nums">
            {page + 1} / {pages}
          </span>
          <button
            type="button"
            disabled={page === pages - 1}
            className="text-accent disabled:text-gray-600"
            onClick={() => setPageIndex(page + 1)}
          >
            <Trans>Next</Trans>
          </button>
        </div>
      )}
      {count > 0 && (
        <div className="flex flex-col px-16">
          <ReviewButton primary={true} disabled={busy} onClick={() => open(selectedFiles)}>
            <Trans>Read selected ({count})</Trans>
          </ReviewButton>
        </div>
      )}
      <div className="flex flex-col gap-8 border-t border-gray-300 px-16 pt-12 text-caption">
        <div className="flex flex-wrap items-center justify-between gap-8">
          <span className="font-semibold text-gray-800">
            <Trans>Summary cache</Trans>
          </span>
          <span className="text-gray-700 tabular-nums">
            {bytes(library.cacheBytes)} / {library.cacheLimit ? bytes(library.cacheLimit) : '—'}
          </span>
        </div>
        <progress
          aria-label={t`Summary cache`}
          className="h-4 w-full accent-accent"
          max={library.cacheLimit || 1}
          value={library.cacheBytes}
        />
        {remaining > 0 && !confirm && (
          <button
            type="button"
            disabled={busy}
            onClick={() => open(restorable, true)}
            className="cursor-pointer text-left font-semibold text-accent disabled:opacity-50"
          >
            <Trans>Open saved summaries ({remaining})</Trans>
          </button>
        )}
        {confirm ? (
          <>
            <p className="text-gray-700">
              <Trans>Close open reviews and clear summaries? Your original demos stay in place.</Trans>
            </p>
            <div className="flex flex-wrap gap-12">
              <button
                type="button"
                disabled={busy}
                className="font-semibold text-red-600"
                onClick={() => {
                  setConfirm(false);
                  clear();
                }}
              >
                <Trans>Clear cache</Trans>
              </button>
              <button type="button" onClick={() => setConfirm(false)}>
                <Trans>Cancel</Trans>
              </button>
            </div>
          </>
        ) : (
          <button
            type="button"
            disabled={busy || !library.cacheBytes}
            className="self-start text-accent disabled:text-gray-600"
            onClick={() => setConfirm(true)}
          >
            <Trans>Clear cache</Trans>
          </button>
        )}
      </div>
    </aside>
  );
}

import React, { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Trans, useLingui } from '@lingui/react/macro';
import type {
  DirectFile,
  DirectFolder,
  DirectLibrary,
  DirectReplay,
  DirectReviewProps,
} from 'csdm/common/types/direct-review';
import { ReviewButton } from 'csdm/ui/habits/review-button';
import { FolderIcon } from 'csdm/ui/icons/folder-icon';
import { RightArrowIcon } from 'csdm/ui/icons/right-arrow-icon';
import { DirectLibraryPanel } from './direct-library';
import { MatchDesk } from './match-desk';
import {
  distinctMatches,
  fileLocation,
  fileName,
  matchExternalDemo,
  retainUnchanged,
  type OpenFile,
} from './direct-session';

const playerKey = 'cs2lighter.direct.player.v1';
const emptyLibrary: DirectLibrary = { files: [], issues: [], cacheBytes: 0, cacheLimit: 0 };

type Work = { kind: 'read' | 'replay' | 'scan' | 'settings'; label: string; completed?: number; total?: number };
type Job = { cancelled: boolean; cancel?: Promise<void> };
function savedPlayer() {
  try {
    const saved = localStorage.getItem(playerKey);
    return saved && /^[1-9]\d{0,19}$/.test(saved) ? saved : '';
  } catch {
    return '';
  }
}

function errorCode(reason: unknown) {
  return (reason instanceof Error ? reason.message : String(reason)).match(/direct-[a-z]+/)?.[0];
}

export function DirectReview(props: DirectReviewProps) {
  const { t } = useLingui();
  const { folders, locale } = props;
  const [library, setLibrary] = useState<DirectLibrary>(emptyLibrary);
  const [opened, setOpened] = useState<OpenFile[]>([]);
  const [current, setCurrent] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [messages, setMessages] = useState<string[]>([]);
  const [playerId, setPlayerId] = useState(savedPlayer);
  const [work, setWork] = useState<Work>();
  const [stopping, setStopping] = useState(false);
  const active = useRef<Job | undefined>(undefined);
  const busy = !!work;
  const matches = distinctMatches(opened);
  const focus = opened.find((item) => item.file.id === current) ?? matches[0];

  function message(error: unknown) {
    switch (errorCode(error)) {
      case 'direct-stale':
        return t`File changed. Refresh the list and open it again.`;
      case 'direct-unavailable':
        return t`The local demo reader is missing.`;
      case 'direct-limit':
        return t`This item exceeds the reader limits.`;
      case 'direct-expired':
        return t`Summary unavailable. Open this file to read it again.`;
      case 'direct-cache':
        return t`Unable to access the summary cache.`;
      case 'direct-invalid':
        return t`Could not read this CS2 demo.`;
      default:
        return t`Could not complete this action. Please try again.`;
    }
  }

  function evict(id: string) {
    setOpened((previous) => previous.filter((item) => item.file.id !== id));
  }

  async function run<T>(task: Work, perform: (job: Job) => Promise<T>) {
    if (active.current) return;
    const job: Job = { cancelled: false };
    active.current = job;
    setMessages([]);
    setWork(task);
    try {
      const value = await perform(job);
      return job.cancelled ? undefined : value;
    } catch (error) {
      if (!job.cancelled && errorCode(error) !== 'direct-cancelled') setMessages([message(error)]);
    } finally {
      if (job.cancel) await job.cancel;
      if (active.current === job) {
        active.current = undefined;
        setWork(undefined);
        setStopping(false);
      }
    }
  }

  function cancel() {
    const job = active.current;
    if (!job || job.cancelled) return;
    job.cancelled = true;
    setStopping(true);
    job.cancel = props.cancel().catch((error) => setMessages([message(error)]));
  }

  async function scan(job: Job, requested?: string) {
    // The reader invalidates old file handles when a scan starts, even if it gets cancelled.
    let updated = false;
    try {
      const next = await props.scan();
      if (job.cancelled) return;
      updated = true;
      setLibrary(next);
      setOpened((items) => retainUnchanged(items, next.files));
      if (requested) {
        const source = matchExternalDemo(next.files, requested);
        if (source) await readFiles(job, [source], false);
        else setMessages([t`This demo isn't listed. Add its folder or check the subfolder setting.`]);
      }
    } finally {
      setSelected([]);
      if (!updated) {
        setLibrary((previous) => ({ ...previous, files: [], issues: [] }));
        setOpened([]);
        setCurrent('');
      }
    }
  }

  const refresh = () => void run({ kind: 'scan', label: t`Looking for local demos…` }, scan);
  const initialDemo = useRef(props.initialDemo);
  const external = useEffectEvent((path?: string) => {
    if (path) void window.csdm.clearStartupArguments();
    if (active.current) {
      if (path) setMessages([t`Finish the current task before opening another demo.`]);
      return;
    }
    void run({ kind: 'scan', label: t`Looking for local demos…` }, (job) => scan(job, path));
  });
  const stopOnExit = useEffectEvent(cancel);
  useEffect(() => {
    // StrictMode mounts twice in development. Only start discovery on the surviving mount.
    const timer = window.setTimeout(external, 0, initialDemo.current);
    const unsubscribe = window.csdm.onOpenDemoFile((path) => {
      window.clearTimeout(timer);
      external(path);
    });
    return () => {
      unsubscribe();
      window.clearTimeout(timer);
      stopOnExit();
    };
  }, []);

  async function changeFolders(next: DirectFolder[], job: Job) {
    await props.onFoldersChange(next);
    if (job.cancelled) return;
    setCurrent('');
    setSelected([]);
    setLibrary((prev) => ({ ...prev, files: [], issues: [] }));
    setWork({ kind: 'scan', label: t`Looking for local demos…` });
    await scan(job);
  }

  function add() {
    void run({ kind: 'settings', label: t`Choose folders` }, async (job) => {
      const paths = await props.onPickFolders();
      const next = [...folders];
      for (const path of paths) {
        if (!next.some((item) => item.path.toLowerCase() === path.toLowerCase()))
          next.push({ path, includeSubFolders: true });
      }
      if (!job.cancelled && next.length !== folders.length) await changeFolders(next, job);
    });
  }

  function bind(id: string) {
    setPlayerId(id);
    try {
      if (id) localStorage.setItem(playerKey, id);
      else localStorage.removeItem(playerKey);
    } catch {
      setMessages([t`Could not save your player selection.`]);
    }
  }

  function read(files: DirectFile[], cachedOnly = false) {
    if (!files.length) return;
    const total = files.length;
    void run({ kind: 'read', label: fileName(files[0]), completed: 0, total }, (job) =>
      readFiles(job, files, cachedOnly),
    );
  }

  async function readFiles(job: Job, files: DirectFile[], cachedOnly: boolean) {
    const total = files.length;
    let first = true;
    for (const [index, file] of files.entries()) {
      if (job.cancelled) break;
      setWork({ kind: 'read', label: fileName(file), completed: index, total });
      try {
        const result = await props.read(file.id, cachedOnly);
        if (job.cancelled) break;
        setLibrary((prev) => ({ ...prev, cacheBytes: result.cacheBytes }));
        setOpened((prev) => [...prev.filter((item) => item.file.id !== file.id), { file, result }]);
        setSelected((prev) => prev.filter((id) => id !== file.id));
        if (first) {
          setCurrent(file.id);
          first = false;
        }
      } catch (error) {
        if (job.cancelled || errorCode(error) === 'direct-cancelled') break;
        evict(file.id);
        if (cachedOnly) {
          setLibrary((prev) => ({
            ...prev,
            files: prev.files.map((item) => (item.id === file.id ? { ...item, cached: false } : item)),
          }));
        }
        setMessages((prev) => [...prev, `${fileLocation(file)} · ${message(error)}`]);
        if (errorCode(error) === 'direct-unavailable') break;
      }
    }
  }

  function loadRound(id: string, number: number): Promise<DirectReplay | undefined> {
    return run({ kind: 'replay', label: t`Reading round ${number}…` }, async (job) => {
      try {
        const replay = await props.replay(id, number);
        if (replay.number !== number) throw new Error('direct-invalid');
        return replay;
      } catch (error) {
        if (!job.cancelled && errorCode(error) === 'direct-stale') evict(id);
        throw error;
      }
    });
  }

  function clear() {
    void run({ kind: 'settings', label: t`Clearing cache…` }, async (job) => {
      await props.clearCache();
      if (job.cancelled) return;
      setOpened([]);
      setSelected([]);
      setCurrent('');
      setLibrary((prev) => ({ ...prev, cacheBytes: 0, files: prev.files.map((file) => ({ ...file, cached: false })) }));
    });
  }

  const index = (work?.completed ?? 0) + 1;
  const total = work?.total ?? 0;
  const nextLocale = locale === 'zh-CN' ? 'en' : 'zh-CN';
  return (
    <main data-review="review-layout" className="flex h-full min-h-0 min-w-0 flex-col bg-gray-50 text-gray-900">
      <header className="flex flex-wrap items-center justify-between gap-12 border-b border-gray-300 bg-gray-100 px-20 py-12">
        <div className="flex min-w-0 flex-wrap items-center gap-12">
          <h1 className="text-subtitle font-semibold">
            <Trans>Direct review</Trans>
          </h1>
          <span className="rounded-4 bg-accent-soft px-8 py-4 text-caption font-semibold text-accent">
            <Trans>No database</Trans>
          </span>
        </div>
        <div className="flex items-center gap-16">
          <button
            type="button"
            disabled={busy}
            className="text-gray-700 hover:text-accent disabled:opacity-50"
            onClick={() => void run({ kind: 'settings', label: t`Language` }, () => props.onLocaleChange(nextLocale))}
          >
            {nextLocale === 'en' ? t`English` : '简体中文'}
          </button>
          <ReviewButton onClick={props.onOpenFull} disabled={busy}>
            <span className="flex items-center gap-8">
              <Trans>Full analysis</Trans>
              <RightArrowIcon className="size-12" />
            </span>
          </ReviewButton>
        </div>
      </header>
      <div className="flex min-h-0 min-w-0 flex-1">
        <DirectLibraryPanel
          key={JSON.stringify(folders)}
          folders={folders}
          library={library}
          opened={opened}
          selected={selected}
          current={focus?.file.id ?? ''}
          locale={locale}
          busy={busy}
          add={add}
          save={(next) => void run({ kind: 'settings', label: t`Manage folders` }, (job) => changeFolders(next, job))}
          refresh={refresh}
          select={setSelected}
          open={read}
          clear={clear}
        />
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {work && (
            <div
              role="status"
              className="flex items-center gap-16 border-b border-accent-muted bg-accent-soft px-16 py-12 text-accent"
            >
              <div className="flex min-w-0 flex-1 flex-col gap-8">
                <div className="flex items-center gap-12">
                  {work.kind === 'read' && (
                    <strong className="shrink-0 tabular-nums">
                      <Trans>
                        Reading {index} of {total}
                      </Trans>
                    </strong>
                  )}
                  <span className="truncate">{work.label}</span>
                </div>
                <progress
                  aria-label={work.label}
                  className="h-4 w-full accent-accent"
                  value={total > 1 ? work.completed : undefined}
                  max={total || 1}
                />
              </div>
              {work.kind !== 'settings' && (
                <ReviewButton disabled={stopping} onClick={cancel}>
                  {stopping ? t`Stopping…` : t`Cancel`}
                </ReviewButton>
              )}
            </div>
          )}
          {messages.length > 0 && (
            <div
              className="flex max-h-1/4 items-start gap-16 overflow-auto border-b border-gray-300 bg-gray-100 px-16 py-12 text-red-600"
              role="alert"
            >
              <ul className="min-w-0 flex-1 break-all">
                {messages.map((item, index) => (
                  <li key={index} className="selectable">
                    {item}
                  </li>
                ))}
              </ul>
              <button
                type="button"
                aria-label={t`Dismiss`}
                className="text-body-strong"
                onClick={() => setMessages([])}
              >
                ×
              </button>
            </div>
          )}
          {focus ? (
            <MatchDesk
              key={focus.file.id + focus.result.contentId}
              current={focus}
              matches={matches}
              playerId={playerId}
              bind={bind}
              busy={busy}
              loadRound={loadRound}
              changeMatch={setCurrent}
            />
          ) : (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-16 overflow-auto p-24 text-center">
              <div className="grid size-64 place-items-center rounded-16 bg-accent-soft text-accent">
                <FolderIcon className="size-32" />
              </div>
              <h2 className="text-heading font-semibold">
                {!folders.length
                  ? t`Choose your demo folder`
                  : library.files.length
                    ? t`Open a demo to review it`
                    : busy
                      ? t`Looking for local demos…`
                      : t`No CS2 demos found`}
              </h2>
              <p className="max-w-3/4 text-gray-700">
                {library.files.length
                  ? t`Click a file for one match, or select several to combine your stats.`
                  : t`Read DEM and ZIP files in place. Only the matches you choose are analyzed.`}
              </p>
              {!library.files.length && (
                <ReviewButton disabled={busy} primary={true} onClick={add}>
                  <Trans>Add folders</Trans>
                </ReviewButton>
              )}
            </div>
          )}
        </div>
      </div>
    </main>
  );
}

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { Trans, useLingui } from '@lingui/react/macro';
import { TeamNumber } from 'csdm/common/types/counter-strike';
import type { HabitsSummary } from 'csdm/common/types/habits';
import type { ReviewWorkspace, WorkspaceRequest } from 'csdm/common/types/review-workspace';
import { useReviewSections, type ReviewPage } from './review-sections';
import { MatchHome } from './match-home';
import { RendererClientMessageName } from 'csdm/server/messages/renderer-client-message-name';
import { ServerPushMessageName } from 'csdm/server/messages/server-push-message-name';
import { Select } from 'csdm/ui/components/inputs/select';
import { useWebSocketClient } from 'csdm/ui/hooks/use-web-socket-client';
import { useGetDemoSourceName } from 'csdm/ui/demos/use-demo-sources';
import { HabitsIdentitySetup } from './habits-identity';
import { HabitsLayout, HabitsPanel } from './habits-layout';
import { readHabitsIdentity, saveHabitsIdentity, type HabitsIdentity } from './habits-storage';
import { readReviewPreferences, saveReviewPreferences, type ReviewPreferences } from './review-storage';
import { ReviewWorkbench } from './review-workbench';
import { ReviewStyle } from './review-style';
import { ReviewProgress } from './review-progress';
import { ReviewMaps } from './review-maps';
import { ReviewMatches } from './review-matches';
import { ReviewButton } from './review-button';
import { ReviewDuels } from './review-duels';
import { AiReviewPanel } from './ai-review-panel';
import { useSettingsOverlay } from 'csdm/ui/settings/use-settings-overlay';
import { SettingsCategory } from 'csdm/ui/settings/settings-category';
import { useImportProgress } from 'csdm/ui/imports/import-progress-provider';
import { PersonalStatsPanels } from './personal-stats-panels';
import { ReviewDeaths } from './review-deaths';

type ReviewData = { key: string; workspace: ReviewWorkspace; summary?: HabitsSummary };

export function HabitsDashboard() {
  const { pathname } = useLocation();
  const [identity, setIdentity] = useState(readHabitsIdentity);
  const [storageError, setStorageError] = useState(false);
  const saveIdentity = useCallback((value: HabitsIdentity | null) => {
    try {
      saveHabitsIdentity(value);
      setIdentity(value);
      setStorageError(false);
    } catch (error) {
      logger.error(error);
      setStorageError(true);
    }
  }, []);
  const sections = useReviewSections();
  const page = (Object.keys(sections) as ReviewPage[]).find((key) => sections[key].url === pathname) ?? 'home';
  return (
    <HabitsLayout
      key={page}
      title={sections[page].title}
      identity={<HabitsIdentitySetup identity={identity} onSave={saveIdentity} />}
    >
      {storageError && (
        <p role="alert" className="text-red-500">
          <Trans>Could not save your account locally. Check that app storage is writable and try again.</Trans>
        </p>
      )}
      {identity?.steamId && <ReviewContent key={identity.steamId} steamId={identity.steamId} page={page} />}
    </HabitsLayout>
  );
}

function ReviewContent({ steamId, page }: { steamId: string; page: ReviewPage }) {
  const { t } = useLingui();
  const { openSettings } = useSettingsOverlay();
  const client = useWebSocketClient();
  const getSourceName = useGetDemoSourceName();
  const [preferences, setPreferences] = useState(() => readReviewPreferences(steamId));
  const [storageError, setStorageError] = useState(false);
  const [data, setData] = useState<ReviewData | null>(null);
  const navigate = useNavigate();
  const sections = useReviewSections();
  const { search } = useLocation();
  const selectedMatch = page === 'deaths' ? new URLSearchParams(search).get('match') : null;
  const selectedRound = Number(new URLSearchParams(search).get('round'));
  const checksum = page === 'home' ? (new URLSearchParams(search).get('match') ?? undefined) : undefined;
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const { progress } = useImportProgress();
  const pendingRefresh = useRef(false);
  const importBusy = useRef(false);
  const { mapName, side, source } = preferences;
  const view: WorkspaceRequest['view'] =
    page === 'home'
      ? 'home'
      : page === 'overview' || page === 'matches'
        ? 'stats'
        : page === 'progress' || page === 'review' || page === 'style'
          ? 'insights'
          : 'index';
  const trainingKey = JSON.stringify(
    view === 'home' || page === 'progress' ? (preferences.focus?.scope ?? null) : null,
  );
  const scope = selectedMatch
    ? { steamId, checksum: selectedMatch, side: undefined }
    : {
        steamId,
        ...(mapName === 'all' ? {} : { mapName }),
        ...(source === 'all' ? {} : { source }),
        ...(side === 'all' ? {} : { side: side === 'ct' ? TeamNumber.CT : TeamNumber.T }),
      };
  const payloadKey = JSON.stringify({
    ...(page === 'home' ? { steamId, checksum } : scope),
    view,
    training: JSON.parse(trainingKey) ?? undefined,
  });
  const requestKey = JSON.stringify([payloadKey, revision, page]);
  const loading = data?.key !== requestKey && failedKey !== requestKey;
  const failed = failedKey === requestKey;
  const update = (patch: Partial<ReviewPreferences>) => {
    const next = { ...preferences, ...patch };
    if (patch.marks) next.marks = Object.fromEntries(Object.entries(patch.marks).slice(-2000));
    setPreferences(next);
    if (patch.tab) void navigate(sections[patch.tab].url);
    try {
      saveReviewPreferences(steamId, next);
      setStorageError(false);
    } catch (error) {
      logger.error(error);
      setStorageError(true);
    }
  };
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const inserted = () => {
      pendingRefresh.current = true;
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (pendingRefresh.current && !importBusy.current) {
          pendingRefresh.current = false;
          setRevision((value) => value + 1);
        }
      }, 1000);
    };
    client.on(ServerPushMessageName.MatchInserted, inserted);
    return () => {
      clearTimeout(timer);
      client.off(ServerPushMessageName.MatchInserted, inserted);
    };
  }, [client]);
  useEffect(() => {
    importBusy.current = Boolean(progress?.isBlocking);
    if (!progress?.isBlocking && pendingRefresh.current) {
      pendingRefresh.current = false;
      setRevision((value) => value + 1);
    }
  }, [progress?.isBlocking]);
  useEffect(() => {
    let cancelled = false;

    const payload: WorkspaceRequest = JSON.parse(payloadKey);
    void Promise.all([
      client.send({ name: RendererClientMessageName.FetchReviewWorkspace, payload }),
      page === 'maps' ? client.send({ name: RendererClientMessageName.FetchHabitsSummary, payload }) : undefined,
    ])
      .then(([workspace, summary]) => {
        if (!cancelled) {
          setData({ key: requestKey, workspace, summary });
          setFailedKey(null);
        }
      })
      .catch((error) => {
        logger.error(error);
        if (!cancelled) setFailedKey(requestKey);
      });
    return () => {
      cancelled = true;
    };
  }, [client, payloadKey, requestKey, page]);
  const current = data?.key === requestKey && !failed ? data : undefined;
  const workspace = current?.workspace;
  const stats = workspace?.stats;
  const insights = workspace?.insights;
  const matches = stats?.matchCount ?? insights?.matchCount ?? current?.summary?.matchCount ?? 0;
  const rounds = stats?.metrics.roundCount ?? insights?.roundCount ?? current?.summary?.roundCount ?? 0;
  const skipped = workspace?.skipped ?? 0;
  return (
    <>
      {selectedMatch && (
        <div data-review="match-back" className="sticky top-0 flex flex-wrap gap-12 bg-gray-50 py-8">
          <ReviewButton
            onClick={() => void navigate(`${sections.home.url}?match=${selectedMatch}&round=${selectedRound}`)}
          >
            <Trans>Back to this match</Trans>
          </ReviewButton>
          <ReviewButton onClick={() => void navigate(sections.deaths.url)}>
            <Trans>All matches</Trans>
          </ReviewButton>
        </div>
      )}
      {page !== 'home' && !selectedMatch && (
        <section
          aria-label={t`Review filters`}
          className="flex flex-wrap items-center gap-12 border-b border-gray-300 pb-12"
        >
          <div className="flex min-w-0 flex-col gap-4">
            <Select
              label={<span className="sr-only">{t`Map`}</span>}
              value={mapName}
              onChange={(mapName) => update({ mapName })}
              options={[
                { value: 'all', label: t`All maps` },
                ...Array.from(
                  new Set([...(data?.workspace.maps ?? []), ...(mapName === 'all' ? [] : [mapName])]),
                  (name) => ({ value: name, label: name }),
                ),
              ]}
            />
          </div>
          <div className="flex flex-col gap-4">
            <Select
              label={<span className="sr-only">{t`Side`}</span>}
              value={side}
              onChange={(side) => update({ side })}
              options={[
                { value: 'all', label: t`Both sides` },
                { value: 'ct', label: 'CT' },
                { value: 't', label: 'T' },
              ]}
            />
          </div>
          <div className="flex min-w-0 flex-col gap-4">
            <Select
              label={<span className="sr-only">{t`Source`}</span>}
              value={source}
              onChange={(source) => update({ source })}
              options={[
                { value: 'all', label: t`All sources` },
                ...Array.from(
                  new Set([...(data?.workspace.sources ?? []), ...(source === 'all' ? [] : [source])]),
                  (value) => ({
                    value,
                    label: getSourceName(value),
                  }),
                ),
              ]}
            />
          </div>
          <div className="flex-1" />
          {view !== 'index' && (
            <div className="flex flex-col gap-4 text-right">
              <p className="text-body-strong tabular-nums">
                {loading ? t`Loading saved data…` : t`${matches} matches · ${rounds} rounds`}
              </p>
            </div>
          )}
          {(mapName !== 'all' || side !== 'all' || source !== 'all') && (
            <button
              className="self-center px-8 text-caption text-accent"
              onClick={() => update({ mapName: 'all', side: 'all', source: 'all' })}
            >
              <Trans>Reset filters</Trans>
            </button>
          )}
        </section>
      )}
      {storageError && (
        <p role="alert" className="text-red-500">
          <Trans>Your changes could not be saved locally. Keep this window open and check storage permissions.</Trans>
        </p>
      )}

      {loading && (
        <p role="status" className="py-24 text-gray-600">
          <Trans>Reading your saved match data…</Trans>
        </p>
      )}
      {(failed || skipped > 0) && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-12 rounded-8 bg-gray-100 p-12">
          {failed ? (
            <Trans>Could not load your review</Trans>
          ) : (
            <Trans>{skipped} matches unavailable. Totals exclude them.</Trans>
          )}
          <ReviewButton onClick={() => setRevision((value) => value + 1)}>
            <Trans>Retry</Trans>
          </ReviewButton>
        </div>
      )}
      {workspace && (
        <>
          {page === 'deaths' ? (
            <ReviewDeaths key={revision} scope={scope} initialRound={selectedMatch ? selectedRound : undefined} />
          ) : page === 'duels' ? (
            <ReviewDuels key={revision} scope={scope} />
          ) : page === 'progress' && insights ? (
            <ReviewProgress insights={insights} preferences={preferences} update={update} />
          ) : page === 'home' && workspace.brief?.rounds.length ? (
            <MatchHome
              key={workspace.brief.checksum}
              initialRound={selectedRound}
              initialTopic={new URLSearchParams(search).get('topic')}
              initialTick={Number(new URLSearchParams(search).get('tick'))}
              brief={workspace.brief}
              library={workspace.library}
              training={workspace.training}
              preferences={preferences}
              update={update}
            />
          ) : page === 'home' || matches === 0 ? (
            <HabitsPanel title={<Trans>No matches in this selection</Trans>}>
              <div className="flex flex-wrap gap-12">
                {page !== 'home' && (
                  <ReviewButton onClick={() => update({ mapName: 'all', side: 'all', source: 'all' })}>
                    <Trans>Reset filters</Trans>
                  </ReviewButton>
                )}
                {page === 'home' && workspace.library.length > 0 && (
                  <ReviewButton onClick={() => void navigate(sections.matches.url)}>
                    {sections.matches.title}
                  </ReviewButton>
                )}
                {page === 'home' && checksum && (
                  <ReviewButton onClick={() => void navigate(sections.home.url)}>
                    <Trans>Latest match</Trans>
                  </ReviewButton>
                )}
                <ReviewButton primary={true} onClick={() => openSettings(SettingsCategory.Folders)}>
                  <Trans>Manage demo folders</Trans>
                </ReviewButton>
              </div>
            </HabitsPanel>
          ) : (
            <>
              {page === 'overview' && stats && <PersonalStatsPanels summary={stats} />}
              {page === 'review' && insights && (
                <ReviewWorkbench insights={insights} preferences={preferences} update={update} />
              )}
              {page === 'style' && insights && (
                <>
                  <ReviewStyle insights={insights} />
                  <AiReviewPanel
                    key={requestKey}
                    scope={{ kind: 'personal', ...scope }}
                    onConfigure={() => openSettings(SettingsCategory.Ai)}
                  />
                </>
              )}
              {page === 'maps' && current?.summary && <ReviewMaps summary={current.summary} steamId={steamId} />}
              {page === 'matches' && stats && <ReviewMatches stats={stats} side={scope.side} />}
            </>
          )}
        </>
      )}
    </>
  );
}

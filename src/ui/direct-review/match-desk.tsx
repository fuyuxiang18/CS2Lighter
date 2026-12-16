import React, { useEffect, useState } from 'react';
import { Trans, useLingui } from '@lingui/react/macro';
import type { DirectReplay, DirectSummary } from 'csdm/common/types/direct-review';
import { getDirectStats, type DirectStats } from 'csdm/common/direct-review/stats';
import { Game } from 'csdm/common/types/counter-strike';
import { getDefaultMaps } from 'csdm/node/database/maps/default-maps';
import { ReviewButton } from 'csdm/ui/habits/review-button';
import { describeRounds, fileLocation, fileName, filterRounds, type Focus, type OpenFile } from './direct-session';
import { RoundViewer } from './round-viewer';

type DeskProps = {
  current: OpenFile;
  matches: OpenFile[];
  playerId: string;
  bind: (id: string) => void;
  busy: boolean;
  loadRound: (id: string, number: number) => Promise<DirectReplay | undefined>;
  changeMatch: (id: string) => void;
};

function percent(n: number | null) {
  return n === null ? '—' : `${n.toFixed(1)}%`;
}

function total(stats: DirectStats) {
  return `${stats.kills} / ${stats.deaths} / ${stats.assists}`;
}

function Headline({ current, stats }: { current: OpenFile; stats?: DirectStats }) {
  const { t } = useLingui();
  const { summary, cached } = current.result;
  const { mapName } = summary;
  const [src, setSrc] = useState('');
  useEffect(() => {
    let visible = true;
    if (getDefaultMaps(Game.CS2).some((map) => map.name === mapName)) {
      void window.csdm
        .getMapThumbnailBase64(mapName, Game.CS2)
        .then((image) => {
          if (visible && image) setSrc(image);
        })
        .catch(() => {
          if (visible) setSrc('');
        });
    }
    return () => {
      visible = false;
    };
  }, [mapName]);
  const count = summary.rounds.length;
  return (
    <section
      data-review="review-banner"
      className="relative flex flex-wrap items-center justify-between gap-12 overflow-hidden rounded-12 px-20 py-16 text-white"
    >
      {src && <img alt="" className="absolute inset-y-0 right-0 h-full object-cover" src={src} />}
      <div className="relative min-w-0">
        <h2 className="flex flex-wrap items-center gap-8 text-heading font-semibold">
          <span className="truncate">{mapName.replace(/^de_/, '').toUpperCase()}</span>
          <span className="rounded-4 bg-white/15 px-8 py-4 text-caption">
            <Trans>{count} rounds</Trans>
          </span>
        </h2>
        <p className="mt-4 truncate text-caption" title={fileLocation(current.file)}>
          {cached ? t`From cache` : t`Direct read`} · {fileName(current.file)}
        </p>
      </div>
      {stats && (
        <dl className="relative flex flex-wrap gap-x-20 gap-y-8 tabular-nums">
          {[
            [t`K / D / A`, total(stats)],
            ['ADR', stats.adr?.toFixed(1) ?? '—'],
            ['KAST', percent(stats.kastPercent)],
            [t`Headshots`, percent(stats.hsPercent)],
          ].map(([label, value]) => (
            <div key={label}>
              <dt className="text-caption">{label}</dt>
              <dd className="text-subtitle font-semibold">{value}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

function ChoosePlayer({ summary, bind }: { summary: DirectSummary; bind: (id: string) => void }) {
  const { t } = useLingui();
  const players = summary.players
    .map((player) => ({ ...player, stats: getDirectStats([summary], player.id) }))
    .filter((player) => player.stats.rounds > 0);
  return (
    <section
      data-review="review-panel"
      className="flex flex-col gap-12 rounded-12 border border-gray-300 bg-gray-100 p-16"
    >
      <h2 className="text-subtitle font-semibold">
        <Trans>Which player are you?</Trans>
      </h2>
      <p className="text-gray-700">
        <Trans>Your selection is remembered across demos, even if your name changes.</Trans>
      </p>
      <div className="grid min-w-0 grid-cols-2 gap-8">
        {players.map(({ id, name, stats }) => (
          <button
            key={id}
            type="button"
            onClick={() => bind(id)}
            title={`${name} · ${id}`}
            className="flex min-w-0 flex-wrap items-center justify-between gap-8 rounded-8 border border-gray-300 bg-gray-50 p-12 text-left transition-colors hover:border-accent-muted hover:bg-accent-soft"
          >
            <span className="flex min-w-0 flex-1 flex-col gap-4">
              <strong className="truncate text-body-strong">{name || id}</strong>
              <span className="truncate text-caption text-gray-700">{id}</span>
            </span>
            <span className="shrink-0 text-right tabular-nums">
              <span className="block text-body-strong">{total(stats)}</span>
              <span className="block text-caption text-gray-700">{t`K / D / A`}</span>
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}

function Combined({
  matches,
  playerId,
  busy,
  changeMatch,
}: Pick<DeskProps, 'matches' | 'playerId' | 'busy' | 'changeMatch'>) {
  const { t } = useLingui();
  const stats = getDirectStats(
    matches.map((item) => item.result.summary),
    playerId,
  );
  const matchCount = stats.matches;
  const rounds = stats.rounds;
  const metrics = [
    [t`K / D / A`, total(stats)],
    ['ADR', stats.adr?.toFixed(1) ?? '—'],
    ['KAST', percent(stats.kastPercent)],
    [t`K/D`, stats.kd?.toFixed(2) ?? '—'],
    [t`Round win rate`, percent(stats.winPercent)],
    [t`Headshots`, percent(stats.hsPercent)],
    [t`Opening duels won`, percent(stats.openingPercent)],
    [t`Opening kills / deaths`, `${stats.openingKills} / ${stats.openingDeaths}`],
    [t`Trade kills`, String(stats.tradeKills)],
    [t`Traded deaths`, String(stats.tradedDeaths)],
  ];
  return (
    <>
      <section
        data-review="review-panel"
        className="flex flex-col gap-16 rounded-12 border border-gray-300 bg-gray-100 p-16"
      >
        <h2 className="text-subtitle font-semibold">
          <Trans>
            {matchCount} unique matches · {rounds} rounds
          </Trans>
        </h2>
        <dl className="grid grid-cols-3 gap-8 tabular-nums lg:grid-cols-5">
          {metrics.map(([label, value]) => (
            <div className="flex flex-col justify-between gap-4 rounded-8 bg-gray-50 p-12" key={label}>
              <dt className="text-caption text-gray-700">{label}</dt>
              <dd className="text-subtitle font-semibold">{value}</dd>
            </div>
          ))}
        </dl>
      </section>
      <section
        data-review="review-panel"
        className="overflow-hidden rounded-12 border border-gray-300 bg-gray-100 p-16"
      >
        <h2 className="mb-12 text-body-strong">
          <Trans>Open a match to review its rounds</Trans>
        </h2>
        <div className="grid grid-cols-6 gap-8 px-12 pb-8 text-caption text-gray-700">
          <span className="col-span-2">
            <Trans>Map</Trans>
          </span>
          <span>
            <Trans>Rounds won</Trans>
          </span>
          <span>
            <Trans>K / D / A</Trans>
          </span>
          <span>ADR</span>
          <span>KAST</span>
        </div>
        {matches.map(({ file, result }) => {
          const m = getDirectStats([result.summary], playerId);
          if (!m.rounds) return null;
          const decided = result.summary.rounds.filter(
            (round) => round.winner && round.players.some((p) => p.id === playerId),
          ).length;
          return (
            <button
              type="button"
              key={result.contentId}
              onClick={() => changeMatch(file.id)}
              disabled={busy}
              title={fileLocation(file)}
              className="grid w-full grid-cols-6 items-center gap-8 border-t border-gray-300 p-12 text-left tabular-nums hover:bg-accent-soft"
            >
              <span className="col-span-2 min-w-0">
                <strong className="block truncate">{result.summary.mapName}</strong>
                <span className="block truncate text-caption text-gray-700">{fileName(file)}</span>
              </span>
              <span>{decided ? `${m.wins} / ${decided}` : '—'}</span>
              <span>{total(m)}</span>
              <span>{m.adr?.toFixed(1) ?? '—'}</span>
              <span>{percent(m.kastPercent)}</span>
            </button>
          );
        })}
      </section>
    </>
  );
}

function MatchRounds({
  current,
  playerId,
  busy,
  loadRound,
}: Pick<DeskProps, 'current' | 'playerId' | 'busy' | 'loadRound'>) {
  const { t } = useLingui();
  const { summary } = current.result;
  const rounds = describeRounds(summary, playerId);
  const [focus, setFocus] = useState<Focus>('all');
  const [number, setNumber] = useState(() => rounds.find((item) => item.stats)?.round.number);
  const subset = filterRounds(rounds, focus);
  const active = subset.find((item) => item.round.number === number) ?? subset[0];
  const categories: Record<Focus, string> = {
    all: t`All rounds`,
    firstDeath: t`Opening deaths`,
    opening: t`Opening kills`,
    trade: t`Trade kills`,
    multi: t`Multi-kills`,
  };
  return (
    <section
      data-review="review-panel"
      className="flex min-w-0 flex-col gap-12 rounded-12 border border-gray-300 bg-gray-100 p-16"
    >
      <div className="flex flex-wrap gap-8">
        {(Object.keys(categories) as Focus[]).map((key) => {
          const filtered = filterRounds(rounds, key);
          return (
            <button
              type="button"
              key={key}
              data-review="scene-tab"
              aria-pressed={key === focus}
              disabled={busy || !filtered.length}
              onClick={() => {
                setFocus(key);
                setNumber(filtered.find((item) => item.stats)?.round.number);
              }}
              className="rounded-8 border px-12 py-8 text-body-strong disabled:opacity-50"
            >
              {categories[key]} <span className="text-caption tabular-nums">{filtered.length}</span>
            </button>
          );
        })}
      </div>
      <div className="flex flex-wrap gap-4 py-4">
        {subset.map(({ round, stats }) => (
          <button
            type="button"
            key={round.number}
            aria-pressed={round.number === active.round.number}
            disabled={busy}
            onClick={() => setNumber(round.number)}
            className={`h-32 min-w-0 rounded-4 px-8 text-caption font-semibold tabular-nums hover:outline ${round.number === active.round.number ? 'bg-gray-900 text-gray-100' : stats?.won === true ? 'bg-accent-soft text-accent' : stats?.won === false ? 'bg-red-400/15 text-red-600' : 'bg-gray-200 text-gray-700'}`}
          >
            <span className="inline-block min-w-0">{round.number}</span>
          </button>
        ))}
      </div>
      {active && (
        <RoundViewer
          key={active.round.number}
          id={current.file.id}
          summary={summary}
          playerId={playerId}
          description={active}
          busy={busy}
          loadRound={loadRound}
        />
      )}
    </section>
  );
}

export function MatchDesk({ current, matches, playerId, bind, busy, loadRound, changeMatch }: DeskProps) {
  const { t } = useLingui();
  const { summary } = current.result;
  const [combined, setCombined] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const player = summary.players.find((p) => p.id === playerId);
  const own = getDirectStats([summary], playerId);
  const stats = player && own.rounds > 0 ? own : undefined;
  const review = !!stats && !choosing;
  return (
    <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
      <div className="flex min-w-0 flex-col gap-12 p-16">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-8">
          <div className="flex flex-wrap gap-8">
            <ReviewButton pressed={!combined} onClick={() => setCombined(false)} disabled={busy}>
              <Trans>Current match</Trans>
            </ReviewButton>
            {playerId && (
              <ReviewButton
                pressed={combined}
                onClick={() => {
                  setCombined(true);
                  setChoosing(false);
                }}
                disabled={busy}
              >
                <Trans>Combined stats</Trans>
              </ReviewButton>
            )}
          </div>
          {playerId && (
            <div className="flex max-w-1/2 min-w-0 items-center gap-8">
              <button
                className="min-w-0 truncate text-body-strong text-accent"
                type="button"
                title={playerId}
                disabled={busy}
                onClick={() => {
                  setChoosing(!choosing);
                  setCombined(false);
                }}
              >
                {choosing && player ? t`Back` : (player?.name ?? t`Change player`)} ▾
              </button>
              <button
                type="button"
                disabled={busy}
                className="shrink-0 text-caption text-gray-700 hover:text-accent"
                onClick={() => {
                  bind('');
                  setCombined(false);
                  setChoosing(false);
                }}
              >
                <Trans>Forget player</Trans>
              </button>
            </div>
          )}
        </div>
        {combined && playerId ? (
          <Combined
            matches={matches}
            playerId={playerId}
            busy={busy}
            changeMatch={(id) => {
              setCombined(false);
              changeMatch(id);
            }}
          />
        ) : (
          <>
            <Headline current={current} stats={stats} />
            {!review ? (
              <>
                {playerId && !stats && (
                  <p className="text-gray-700">
                    <Trans>Your saved player did not take part in this match.</Trans>
                  </p>
                )}
                <ChoosePlayer
                  summary={summary}
                  bind={(id) => {
                    bind(id);
                    setChoosing(false);
                  }}
                />
              </>
            ) : (
              <MatchRounds key={playerId} current={current} playerId={playerId} busy={busy} loadRound={loadRound} />
            )}
          </>
        )}
      </div>
    </div>
  );
}

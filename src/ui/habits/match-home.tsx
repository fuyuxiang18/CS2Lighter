import React, { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { Trans, useLingui } from '@lingui/react/macro';
import { TeamNumber, Game } from 'csdm/common/types/counter-strike';
import type { ReviewWorkspace, MatchBrief, RoundPick, RoundMoment } from 'csdm/common/types/review-workspace';
import { useGetMapThumbnailSrc } from 'csdm/ui/maps/use-get-map-thumbnail-src';
import { useGetDemoSourceName } from 'csdm/ui/demos/use-demo-sources';
import { useFormatDate } from 'csdm/ui/hooks/use-format-date';
import { RoutePath, buildMatchPath } from 'csdm/ui/routes-paths';
import { Select } from 'csdm/ui/components/inputs/select';
import { useTranslateEconomyType } from 'csdm/ui/match/economy/team-economy-breakdown/use-translate-economy-type';
import { ReviewButton } from './review-button';
import { useReviewLabels } from './use-review-labels';
import type { ReviewPreferences } from './review-storage';
import { selectReviewMoment } from './scene-window';
import { RoundReplay, useMoments } from './round-replay';

type Props = {
  initialRound: number;
  initialTopic: string | null;
  initialTick: number;
  brief: MatchBrief;
  library: ReviewWorkspace['library'];
  training: ReviewWorkspace['training'];
  preferences: ReviewPreferences;
  update: (patch: Partial<ReviewPreferences>) => void;
};
function markKey(round: RoundPick) {
  return `${round.lesson?.category ?? 'round'}:${round.checksum}:${round.roundNumber}`;
}
function Banner({ brief, library }: Pick<Props, 'brief' | 'library'>) {
  const { t } = useLingui();
  const navigate = useNavigate();
  const format = useFormatDate();
  const thumbnail = useGetMapThumbnailSrc();
  const getSource = useGetDemoSourceName();
  const { mapName, metrics: m, result, previous } = brief;
  const delta = previous.adr !== null && m.adr !== null ? m.adr - previous.adr : null;
  const count = previous.matches;
  return (
    <section
      data-review="review-banner"
      className="relative flex flex-wrap items-center justify-between gap-20 overflow-hidden rounded-16 px-24 py-20 text-white"
    >
      <img className="absolute inset-y-0 right-0 h-full object-cover" alt="" src={thumbnail(mapName, Game.CS2)} />
      <div className="relative flex min-w-0 flex-col gap-8">
        <div className="flex flex-wrap items-center gap-12">
          <span data-review="match-outcome" className="rounded-4 px-8 py-4 text-body-strong" data-result={result}>
            {result === 'win' ? t`Win` : result === 'loss' ? t`Loss` : result === 'tie' ? t`Tie` : t`Match`}
          </span>
          <h2 className="text-title font-semibold">{mapName.replace(/^de_/, '').toUpperCase()}</h2>
          <span className="text-caption">{getSource(brief.source)}</span>
        </div>
        <div className="flex flex-wrap items-center gap-12">
          <div data-review="match-switch" className="min-w-0">
            <Select
              value={brief.checksum}
              options={library.map((item) => ({
                value: item.checksum,
                label: `${format(item.date, { second: undefined })}  ·  ${item.mapName}`,
              }))}
              onChange={(id) => void navigate(`${RoutePath.Habits}?match=${id}`)}
            />
          </div>
          <Link className="text-caption font-semibold" to={buildMatchPath(brief.checksum)}>
            <Trans>Scoreboard</Trans> ↗
          </Link>
        </div>
      </div>
      <dl className="relative flex flex-wrap items-start gap-20 tabular-nums">
        {[
          [t`Rounds won`, `${m.roundWins} / ${m.roundCount}`],
          [t`K / D / A`, `${m.kills} / ${m.deaths} / ${m.assists}`],
          [t`Opening duels won`, `${m.openingKills} / ${m.openingAttempts}`],
          ['ADR', m.adr?.toFixed(1) ?? '—'],
        ].map(([name, value]) => (
          <div key={name}>
            <dt className="text-caption">{name}</dt>
            <dd className="mt-4 text-heading font-semibold">{value}</dd>
          </div>
        ))}
        {delta !== null && (
          <div className="w-full text-right text-caption">
            <Trans>ADR vs previous {count} comparable matches</Trans> {delta > 0 ? '+' : ''}
            {delta.toFixed(1)}
          </div>
        )}
      </dl>
    </section>
  );
}

export function MatchHome({
  initialRound,
  initialTopic,
  initialTick,
  brief,
  library,
  preferences,
  training,
  update,
}: Props) {
  const { t } = useLingui();
  const labels = useReviewLabels();
  const moments = useMoments();
  const { translateEconomyType: economy } = useTranslateEconomyType();
  const { marks, focus } = preferences;
  const [params, setParams] = useSearchParams();
  const picks = brief.picks.map((n) => brief.rounds.find((r) => r.roundNumber === n)!);
  const [defaultNumber] = useState(() => (picks.find((r) => !marks[markKey(r)]) ?? picks[0]).roundNumber);
  const original =
    brief.rounds.find((item) => item.roundNumber === initialRound) ??
    brief.rounds.find((item) => item.roundNumber === defaultNumber) ??
    picks[0];
  const selected = original.roundNumber;
  const kind = params.get('moment');
  const round = useMemo(
    () => (initialRound === selected ? selectReviewMoment(original, initialTick, initialTopic, kind) : original),
    [initialRound, selected, original, initialTick, initialTopic, kind],
  );
  const { lesson, anchor } = round;
  const isDefault = round === original;
  const side = round.side === TeamNumber.CT ? 'CT' : 'T';
  const key = isDefault ? markKey(round) : `${markKey(round)}:${anchor.kind}:${anchor.tick}`;
  const done = picks.filter((item) => marks[markKey(item)]).length;
  const [replace, setReplace] = useState(false);
  const pinned =
    focus &&
    focus.scope.cardId === lesson?.category &&
    focus.scope.side === round.side &&
    focus.scope.mapName === brief.mapName &&
    focus.scope.source === brief.source &&
    focus.scope.buildNumber === brief.buildNumber &&
    focus.scope.gameMode === brief.gameMode;
  const select = (n: number, moment?: RoundMoment) => {
    setReplace(false);
    setParams(
      (previous) => {
        previous.set('round', String(n));
        previous.delete('topic');
        if (moment) {
          previous.set('tick', String(moment.tick));
          previous.set('moment', moment.kind);
        } else {
          previous.delete('tick');
          previous.delete('moment');
        }
        return previous;
      },
      { replace: true },
    );
  };
  const finish = () => {
    const next = { ...marks };
    if (next[key]) delete next[key];
    else {
      next[key] = 'reviewed' as const;
      const nextPick = picks.find((r) => !next[markKey(r)]);
      if (nextPick && isDefault) select(nextPick.roundNumber);
    }
    update({ marks: next });
  };
  const train = () => {
    if (!lesson) return;
    if (focus && !replace) {
      setReplace(true);
      return;
    }
    select(selected);
    update({
      focus: {
        action: labels.cards[lesson.category].action,
        scope: {
          cardId: lesson.category,
          side: round.side,
          mapName: brief.mapName,
          gameMode: brief.gameMode,
          source: brief.source,
          buildNumber: brief.buildNumber,
          startedAt: new Date().toISOString(),
        },
      },
    });
    setReplace(false);
  };
  function title(r: RoundPick) {
    if (r.anchor.kind === 'clutch' && r.clutchWon && r.clutchOpponents !== null) {
      const opponents = r.clutchOpponents;
      return t`Clutch won · 1v${opponents}`;
    }
    if (r.lesson) return labels.cards[r.lesson.category].title;
    if ((r.anchor.kind === 'kill' || r.anchor.kind === 'opening-kill') && r.kills >= 2) {
      const { kills, damage } = r;
      return t`${kills}K · ${damage} DMG`;
    }
    if (r.tradeCovered && (r.anchor.kind === 'death' || r.anchor.kind === 'opening-death'))
      return t`Teammate traded you`;
    return moments[r.anchor.kind];
  }
  const spacing = t`Watch the spacing between you and your teammate just before the trade.`;
  const route = t`Compare your route with the nearest teammate at the moment of contact.`;
  const flash = t`Check where your teammate was when the flash landed. Can you repeat the timing?`;
  const guidance: Record<RoundMoment['kind'], string> = {
    trade: spacing,
    'team-flash': labels.cards['team-flashes'].question,
    'enemy-flash': flash,
    'flash-assist': flash,
    throw: t`Who was ready to move when your utility landed?`,
    utility: t`Watch what changed on the map after your utility dealt damage.`,
    'opening-death': labels.cards['opening-deaths'].question,
    'opening-kill': t`Watch the first contact and how the team used the advantage.`,
    clutch: round.clutchWon
      ? t`Replay your first move after you were left alone. Which fight did you take first?`
      : labels.cards['lost-clutches'].question,
    death: round.tradeCovered ? spacing : route,
    'other-death': t`Check the last few seconds of your route and the round clock.`,
    kill: round.kills > 1 ? t`After the first kill, did you move or hold your position for the next contact?` : route,
    plant: t`Where were your teammates when the bomb was planted?`,
    defuse: t`Check who was still alive and how much time was left when you defused.`,
    start: t`Watch how you and your nearest teammate split up at the start.`,
  };
  const advice = lesson ? labels.cards[lesson.category] : null;
  const completed = training?.recent.matchCount ?? 0;
  const reference = lesson?.reference;
  const { kills, deaths, damage } = round;
  const sample = lesson?.matches ?? 1;
  return (
    <>
      <Banner brief={brief} library={library} />
      {focus && (
        <Link
          to={RoutePath.HabitsProgress}
          className="flex flex-wrap items-center gap-12 rounded-8 border border-accent-muted bg-accent-soft px-16 py-12 text-body"
        >
          <strong className="text-accent">
            <Trans>Current goal</Trans> · {focus.scope.mapName} · {focus.scope.side === TeamNumber.CT ? 'CT' : 'T'}
          </strong>
          <span>{focus.action}</span>
          <span className="ml-auto text-caption font-semibold text-accent">
            {training && training.recent.denominator > 0 ? (
              <>
                {labels.cards[focus.scope.cardId].title} · {training.earlier.occurrenceCount}/
                {training.earlier.denominator} → {training.recent.occurrenceCount}/{training.recent.denominator}
              </>
            ) : (
              <Trans>{completed} new matches</Trans>
            )}{' '}
            ↗
          </span>
        </Link>
      )}
      <nav
        aria-label={t`Played rounds`}
        data-review="round-strip"
        className="flex items-center gap-4 overflow-x-auto py-4"
      >
        {brief.rounds.map((item, i) => {
          const n = item.roundNumber;
          const result = item.won ? t`Win` : t`Loss`;
          const team = item.side === TeamNumber.CT ? 'CT' : 'T';
          return (
            <React.Fragment key={n}>
              {item.side !== brief.rounds[i - 1]?.side && (
                <span className="flex items-center px-4 text-caption font-semibold text-gray-600">{team}</span>
              )}
              <button
                type="button"
                data-won={item.won}
                aria-pressed={n === selected}
                title={`R${n} · ${team} · ${result} · ${item.kills}K · ${item.damage} DMG`}
                aria-label={`R${n} ${team} ${result}`}
                className="relative min-w-24 flex-1 rounded-4 py-8 text-body-strong tabular-nums"
                onClick={() => select(n)}
              >
                {n}
                {marks[markKey(item)] && <span className="absolute right-0 bottom-0 text-caption">✓</span>}
              </button>
            </React.Fragment>
          );
        })}
      </nav>
      <div data-review="match-stage" className="grid min-w-0 items-start gap-16">
        <RoundReplay
          key={`${selected}:${anchor.kind}:${anchor.tick}`}
          round={round}
          onMoment={(item) => select(selected, item)}
        />
        <div data-review="match-notes" className="flex min-w-0 flex-col gap-16">
          <section
            data-review="review-panel"
            className="flex min-w-0 flex-col gap-12 rounded-16 border border-gray-300 bg-gray-100 p-20"
          >
            <div className="flex items-center justify-between gap-8">
              <h2 className="text-subtitle font-semibold">
                <Trans>Start here</Trans>
              </h2>
              <span className="text-caption text-gray-600">
                <Trans>Reviewed</Trans> {done} / {picks.length}
              </span>
            </div>
            <div className="flex flex-col gap-8">
              {picks.map((item) => (
                <button
                  type="button"
                  key={item.roundNumber}
                  aria-pressed={item.roundNumber === selected && isDefault}
                  onClick={() => select(item.roundNumber)}
                  data-review="pick-row"
                  className="flex flex-wrap items-center gap-12 rounded-8 border p-12 text-left"
                >
                  <strong className="tabular-nums">R{item.roundNumber}</strong>
                  <span className="text-body-strong">{title(item)}</span>
                  <span className="ml-auto text-caption text-gray-600">
                    {marks[markKey(item)]
                      ? '✓'
                      : item.lesson?.reference
                        ? t`Side by side`
                        : item.won
                          ? t`Win`
                          : t`Loss`}
                  </span>
                </button>
              ))}
            </div>
          </section>
          <section
            data-review="review-panel"
            className="flex min-w-0 flex-col gap-12 rounded-16 border border-gray-300 bg-gray-100 p-20"
          >
            <div className="flex flex-wrap items-center gap-8 text-caption text-gray-600">
              <strong className="text-body-strong text-accent">
                R{selected} · {side}
              </strong>{' '}
              {round.economyType && economy(round.economyType)} ·{' '}
              <Trans>
                {kills} K / {deaths} D · {damage} DMG
              </Trans>
            </div>
            <h2 className="text-subtitle font-semibold">{isDefault ? title(round) : moments[anchor.kind]}</h2>
            {lesson && advice ? (
              <>
                <p className="text-body text-gray-700">{advice.question}</p>
                <div className="rounded-8 bg-gray-75 p-12">
                  <p className="text-caption text-gray-600">
                    {brief.mapName} · {side} · <Trans>{sample} matches</Trans>
                  </p>
                  <p className="mt-4 text-body-strong">
                    {advice.title} {lesson.occurrences} / {lesson.opportunities} ·{' '}
                    {lesson.category === 'lost-clutches'
                      ? `1v${round.clutchOpponents}`
                      : labels.denominators[
                          (
                            {
                              'opening-deaths': 'opening-duels',
                              'opening-advantage-lost': 'opening-kill-rounds',
                              'untraded-deaths': 'death-rounds',
                              'team-flashes': 'flash-rounds',
                            } as const
                          )[lesson.category]
                        ]}
                  </p>
                  {reference && (
                    <p className="mt-8 text-body text-accent">
                      <Trans>Compare</Trans> · {`R${reference.roundNumber}`} ·{' '}
                      {reference.economyType && economy(reference.economyType)}{' '}
                      {lesson.category === 'untraded-deaths'
                        ? t`Teammate traded you`
                        : lesson.category === 'lost-clutches'
                          ? t`Clutch won`
                          : moments[reference.anchor.kind]}
                    </p>
                  )}
                </div>
                <p className="text-body-strong">{advice.action}</p>
              </>
            ) : (
              <p className="text-gray-700">{guidance[anchor.kind]}</p>
            )}
            <div className="flex flex-wrap items-center gap-8">
              <ReviewButton primary={!marks[key]} onClick={finish}>
                {marks[key]
                  ? t`Undo review`
                  : isDefault && picks.some((p) => p.roundNumber !== selected && !marks[markKey(p)])
                    ? t`Mark and continue`
                    : t`Mark reviewed`}
              </ReviewButton>
              {advice && !pinned && (
                <ReviewButton onClick={train}>{replace ? t`Confirm replacement` : t`Set as next goal`}</ReviewButton>
              )}
              {advice && replace && (
                <ReviewButton onClick={() => setReplace(false)}>
                  <Trans>Cancel</Trans>
                </ReviewButton>
              )}
              {round.deaths > 0 && (
                <Link
                  className="text-body-strong text-accent"
                  to={`${RoutePath.HabitsDeaths}?match=${brief.checksum}&round=${selected}`}
                >
                  <Trans>Inspect death</Trans> →
                </Link>
              )}
            </div>
          </section>
        </div>
      </div>
    </>
  );
}

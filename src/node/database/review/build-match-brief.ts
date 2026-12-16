import type { PersonalMatchStats, PersonalRoundStats } from 'csdm/common/types/personal-stats';
import type { MatchBrief, RoundMoment, RoundPick, RoundScene } from 'csdm/common/types/review-workspace';
import type { ReviewCardId } from 'csdm/common/types/review-insights';
import { playerLibrary, newestFirst } from 'csdm/node/database/personal-stats/round-samples';
import { calculatePersonalMetrics } from 'csdm/node/database/personal-stats/personal-metrics';

function moments(round: PersonalRoundStats) {
  const result: RoundMoment[] = [];
  if (!Number.isSafeInteger(round.startTick) || round.startTick < 0 || round.roundNumber <= 0) return result;
  function add(kind: RoundMoment['kind'], tick: number | null | undefined) {
    if (typeof tick !== 'number' || !Number.isSafeInteger(tick) || tick < round.startTick) return;
    result.push({ kind, tick });
  }
  if (round.openingDeath) add('opening-death', round.openingDeathTick);
  if (round.openingKill) add('opening-kill', round.openingKillTick);
  if (round.tradeKillTick !== round.openingKillTick) add('trade', round.tradeKillTick);
  for (const tick of round.killTicks ?? [round.firstKillTick]) {
    if (!result.some((item) => item.tick === tick && (item.kind === 'trade' || item.kind === 'opening-kill')))
      add('kill', tick);
  }
  for (const tick of round.enemyDeathTicks ?? []) {
    if (!round.openingDeath || tick !== round.openingDeathTick) add('death', tick);
  }
  if (!round.openingDeath && !round.enemyDeathTicks?.length) add('other-death', round.deathTick);
  add('clutch', round.clutchTick);
  add('team-flash', round.teamFlashTick);
  add('enemy-flash', round.enemyFlashTick);
  add('flash-assist', round.flashAssistTick);
  add('plant', round.plantTick);
  add('defuse', round.defuseTick);
  add('utility', round.utilityDamageTick);
  add('throw', round.firstUtilityTick);
  if (result.length === 0) add('start', round.startTick);
  return result.sort((a, b) => a.tick - b.tick);
}
function scene(match: PersonalMatchStats, round: PersonalRoundStats, anchor: RoundMoment): RoundScene {
  const { checksum, mapName, date, tickrate, steamId } = match;
  const { roundNumber, won, side, startTick, economyType, kills, deaths, damage } = round;
  return {
    checksum,
    mapName,
    date,
    tickrate,
    steamId,
    roundNumber,
    won,
    side,
    startTick,
    economyType,
    kills,
    deaths,
    damage,
    anchor,
  };
}
type Context = { round: PersonalRoundStats; match: PersonalMatchStats };
type Pattern = {
  category: ReviewCardId;
  eligible: (r: PersonalRoundStats) => boolean;
  occurred: (r: PersonalRoundStats) => boolean;
  event: (r: PersonalRoundStats) => RoundMoment['kind'];
};
function patterns(round: PersonalRoundStats): Pattern[] {
  return [
    {
      category: 'lost-clutches',
      eligible: (r) => round.clutchOpponents !== null && r.clutchOpponents === round.clutchOpponents,
      occurred: (r) => !r.clutchWon,
      event: () => 'clutch',
    },
    {
      category: 'opening-advantage-lost',
      eligible: (r) => r.openingKill,
      occurred: (r) => !r.won,
      event: () => 'opening-kill',
    },
    {
      category: 'opening-deaths',
      eligible: (r) => r.openingKill !== r.openingDeath,
      occurred: (r) => r.openingDeath,
      event: (r) => (r.openingDeath ? 'opening-death' : 'opening-kill'),
    },
    {
      category: 'team-flashes',
      eligible: (r) => !r.shotsIncomplete && (r.flashesThrown > 0 || r.teammatesFlashed > 0 || r.enemiesFlashed > 0),
      occurred: (r) => r.teammatesFlashed > 0,
      event: (r) => (r.teammatesFlashed > 0 ? 'team-flash' : 'enemy-flash'),
    },
    {
      category: 'untraded-deaths',
      eligible: (r) => r.deaths === 1 && r.tradeEligibleDeaths === 1,
      occurred: (r) => r.tradedDeaths === 0,
      event: (r) => (r.openingDeath ? 'opening-death' : 'death'),
    },
  ];
}
function pick({ round, match }: Context, all: Context[]): RoundPick {
  const events = moments(round);
  const alternatives = patterns(round).flatMap(({ category, eligible, occurred, event }) => {
    if (!eligible(round) || !occurred(round)) return [];
    const anchor = events.find(
      (item) =>
        item.kind === event(round) &&
        (category === 'team-flashes' || round.roundEndTick === undefined || item.tick <= round.roundEndTick),
    );
    if (!anchor) return [];
    const comparable = all.filter((item) => item.round.side === round.side && eligible(item.round));
    const opposite = comparable.filter((item) => !occurred(item.round));
    // Prefer similar buys, then a previous match. Keep the latest on a tie.
    const score = (item: Context) =>
      Number(round.economyType !== null && item.round.economyType === round.economyType) * 2 +
      Number(item.match.checksum !== match.checksum);
    let reference: RoundScene | null = null;
    for (const candidate of opposite.toSorted(
      (a, b) => score(b) - score(a) || newestFirst(a.match, b.match) || b.round.roundNumber - a.round.roundNumber,
    )) {
      const timing = moments(candidate.round).find(
        (item) =>
          item.kind === event(candidate.round) &&
          (category === 'team-flashes' ||
            candidate.round.roundEndTick === undefined ||
            item.tick <= candidate.round.roundEndTick),
      );
      if (timing) {
        reference = scene(candidate.match, candidate.round, timing);
        break;
      }
    }
    return [
      {
        anchor,
        lesson: {
          category,
          matches: new Set(comparable.map((item) => item.match.checksum)).size,
          opportunities: comparable.length,
          occurrences: comparable.length - opposite.length,
          reference,
        },
      },
    ];
  });
  const best = round.clutchWon ? undefined : (alternatives.find((item) => item.lesson.reference) ?? alternatives[0]);
  const anchor =
    best?.anchor ??
    events.find((item) => item.kind === 'clutch' || item.kind === 'opening-kill' || item.kind === 'trade') ??
    events.find((item) => item.kind === 'kill' || item.kind === 'death' || item.kind === 'flash-assist') ??
    events[0];
  return {
    ...scene(match, round, anchor),
    moments: events,
    lesson: best?.lesson ?? null,
    clutchOpponents: round.clutchOpponents,
    clutchWon: round.clutchWon,
    flashAssists: round.flashAssists,
    tradeKills: round.tradeKills,
    openingKill: round.openingKill,
    openingDeath: round.openingDeath,
    tradeCovered: round.tradeEligibleDeaths === 1 && round.tradedDeaths === 1,
  };
}
function highlights(rounds: RoundPick[]) {
  const selected = new Set<number>();
  const lessons = rounds
    .filter((r) => r.lesson)
    .sort(
      (a, b) =>
        Number(Boolean(b.lesson?.reference)) - Number(Boolean(a.lesson?.reference)) ||
        (b.lesson?.occurrences ?? 0) - (a.lesson?.occurrences ?? 0) ||
        Number(a.won) - Number(b.won),
    );
  const bright = rounds
    .filter(
      (r) => r.won && !r.lesson && (r.clutchWon || r.kills > 0 || r.flashAssists > 0 || r.anchor.kind === 'defuse'),
    )
    .sort((a, b) => Number(b.clutchWon) - Number(a.clutchWon) || b.kills - a.kills || b.damage - a.damage);
  if (lessons[0]) selected.add(lessons[0].roundNumber);
  const other = lessons.find((item) => item.lesson?.category !== lessons[0].lesson?.category);
  if (other) selected.add(other.roundNumber);
  if (bright[0]) selected.add(bright[0].roundNumber);
  for (const item of [...lessons, ...bright, ...rounds.toSorted((a, b) => b.damage - a.damage)]) {
    if (selected.size >= 3) break;
    selected.add(item.roundNumber);
  }
  return [...selected];
}
export function buildMatchBrief(selected: PersonalMatchStats, input: PersonalMatchStats[]): MatchBrief {
  const [match] = playerLibrary([selected], selected.steamId);
  const { checksum, mapName, date, source, result, gameMode, buildNumber, demoRoundCount } = match;
  const previous = playerLibrary(input, match.steamId)
    .filter(
      (m) =>
        m.checksum !== checksum &&
        m.mapName === mapName &&
        m.source === source &&
        m.gameMode === gameMode &&
        m.buildNumber === buildNumber &&
        buildNumber > 0 &&
        Date.parse(m.date) < Date.parse(date) &&
        m.rounds.length > 0,
    )
    .sort(newestFirst)
    .slice(0, 10);
  const historical = calculatePersonalMetrics(previous);
  const all = [match, ...previous].flatMap((m) => m.rounds.map((round) => ({ round, match: m })));
  const rounds = match.rounds
    .filter((r) => Number.isSafeInteger(r.startTick) && r.startTick >= 0 && r.roundNumber > 0)
    .toSorted((a, b) => a.roundNumber - b.roundNumber)
    .map((round) => pick({ round, match }, all));
  return {
    checksum,
    mapName,
    date,
    source,
    result,
    gameMode,
    buildNumber,
    demoRoundCount,
    metrics: calculatePersonalMetrics([match]),
    previous: {
      matches: previous.length,
      adr: historical.adr,
      openingKills: historical.openingKills,
      openingAttempts: historical.openingAttempts,
    },
    rounds,
    picks: highlights(rounds),
  };
}

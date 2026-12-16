import type { DirectRound, DirectSide, DirectSummary } from 'csdm/common/types/direct-review';

type Counts = {
  kills: number;
  deaths: number;
  assists: number;
  headshots: number;
  damage: number;
  openingKills: number;
  openingDeaths: number;
  tradedDeaths: number;
  tradeKills: number;
};
export type DirectRoundStats = Counts & { side: DirectSide; won: boolean | null; kast: boolean };
export type DirectStats = Counts & {
  matches: number;
  rounds: number;
  wins: number;
  adr: number | null;
  kd: number | null;
  hsPercent: number | null;
  winPercent: number | null;
  openingPercent: number | null;
  kastPercent: number | null;
};

function emptyCounts(): Counts {
  return {
    kills: 0,
    deaths: 0,
    assists: 0,
    headshots: 0,
    damage: 0,
    openingKills: 0,
    openingDeaths: 0,
    tradedDeaths: 0,
    tradeKills: 0,
  };
}

export function getDirectRoundStats(
  round: DirectRound,
  playerId: string,
  tickRate: number,
): DirectRoundStats | undefined {
  const roster = new Map(round.players.map((player) => [player.id, player]));
  const player = roster.get(playerId);
  if (!player || !playerId) return;
  const stats = emptyCounts();
  stats.damage = player.damage;
  const dead = new Set<string>();
  const pending = new Map<string, { tick: number; victim: string }[]>();
  let opening = true;
  // Stable ordering retains the demo's event order within one tick.
  const events = round.kills.toSorted((a, b) => a.tick - b.tick);
  for (const { killer, victim, assister, tick, headshot } of events) {
    const earlier = pending.get(victim) ?? [];
    pending.delete(victim);
    dead.add(victim);
    if (victim === playerId) stats.deaths++;
    const side = roster.get(killer)?.side;
    const other = roster.get(victim)?.side;
    if (!side || !other || side === other) continue;
    if (killer === playerId) {
      stats.kills++;
      if (headshot) stats.headshots++;
    } else if (assister === playerId && player.side === side) {
      stats.assists++;
    }
    if (tick > (round.decisionTick ?? round.endTick)) continue;
    if (opening) {
      stats.openingKills = Number(killer === playerId);
      stats.openingDeaths = Number(victim === playerId);
      opening = false;
    }
    if (dead.has(killer) || !Number.isFinite(tickRate) || tickRate <= 0) continue;
    // One response can trade several teammates. Count it just once for the responder.
    let trade = false;
    for (const loss of earlier) {
      if (loss.victim === killer || roster.get(loss.victim)?.side !== side || tick - loss.tick > 5 * tickRate) continue;
      trade = true;
      if (loss.victim === playerId) stats.tradedDeaths++;
    }
    if (trade && killer === playerId) stats.tradeKills++;
    const outstanding = pending.get(killer) ?? [];
    outstanding.push({ tick, victim });
    pending.set(killer, outstanding);
  }
  return {
    ...stats,
    side: player.side,
    won: round.winner ? round.winner === player.side : null,
    kast: stats.kills > 0 || stats.assists > 0 || stats.deaths === 0 || stats.tradedDeaths > 0,
  };
}

function divide(value: number, total: number, scale = 1) {
  return total > 0 ? (scale * value) / total : null;
}

// Caller deduplicates by SHA-256 of uncompressed bytes before combining summaries.
export function getDirectStats(matches: DirectSummary[], playerId: string): DirectStats {
  const totals = emptyCounts();
  let rounds = 0;
  let appearances = 0;
  let decided = 0;
  let wins = 0;
  let kast = 0;
  for (const match of matches) {
    const before = rounds;
    for (const round of match.rounds) {
      const stats = getDirectRoundStats(round, playerId, match.tickRate);
      if (!stats) continue;
      rounds++;
      if (stats.won !== null) decided++;
      if (stats.won) wins++;
      if (stats.kast) kast++;
      for (const key of Object.keys(totals) as (keyof Counts)[]) totals[key] += stats[key];
    }
    if (before !== rounds) appearances++;
  }
  return {
    ...totals,
    matches: appearances,
    rounds,
    wins,
    adr: divide(totals.damage, rounds),
    kd: divide(totals.kills, totals.deaths),
    hsPercent: divide(totals.headshots, totals.kills, 100),
    winPercent: divide(wins, decided, 100),
    openingPercent: divide(totals.openingKills, totals.openingKills + totals.openingDeaths, 100),
    kastPercent: divide(kast, rounds, 100),
  };
}

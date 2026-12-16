import type { PersonalMatchStats, PersonalRoundStats } from 'csdm/common/types/personal-stats';
import { playingSide } from './combat-events';

/** Prefer the richer snapshot when a cache refresh supplied the same match twice. */
export function playerLibrary(input: PersonalMatchStats[], steamId: string): PersonalMatchStats[] {
  const unique = new Map<string, PersonalMatchStats>();
  for (const match of input) {
    if (match.steamId !== steamId) continue;
    const rounds = new Map<number, PersonalRoundStats>();
    for (const round of match.rounds) {
      if (Number.isInteger(round.roundNumber) && round.roundNumber > 0 && playingSide(round.side))
        rounds.set(round.roundNumber, round);
    }
    if ((unique.get(match.checksum)?.rounds.length ?? -1) > rounds.size) continue;
    unique.set(match.checksum, { ...match, rounds: [...rounds.values()] });
  }
  return [...unique.values()];
}

export function newestFirst(a: PersonalMatchStats, b: PersonalMatchStats): number {
  const aDate = Date.parse(a.date);
  const bDate = Date.parse(b.date);
  return (
    (Number.isFinite(bDate) ? bDate : -Infinity) - (Number.isFinite(aDate) ? aDate : -Infinity) ||
    a.checksum.localeCompare(b.checksum)
  );
}

/** Legacy records don't distinguish eligible deaths. Retain their historical, all-deaths basis. */
export function tradeDeaths(round: PersonalRoundStats): number {
  return round.tradeEligibleDeaths ?? round.deaths;
}

export function untradedTick(round: PersonalRoundStats): number | null {
  const traded = [...(round.tradedDeathTicks ?? [])];
  for (const tick of round.tradeEligibleDeathTicks ?? []) {
    const index = traded.indexOf(tick);
    if (index < 0) return tick;
    traded.splice(index, 1);
  }
  return round.deaths === 1 && round.tradedDeaths === 0 ? round.deathTick : null;
}

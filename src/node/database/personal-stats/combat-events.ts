import { TeamNumber } from 'csdm/common/types/counter-strike';
import type { PersonalStatsSide } from 'csdm/common/types/personal-stats';
import type { RoundRow } from '../rounds/round-table';
import type { DamageRow } from '../damages/damage-table';
import type { KillRow } from '../kills/kill-table';
import type { ShotRow } from '../shots/shot-table';
import type { PlayerBlindRow } from '../player-blinds/player-blind-table';
import type { BombPlantedRow } from '../bomb-planted/bomb-planted-table';
import type { BombDefusedRow } from '../bomb-defused/bomb-defused-table';
import type { ClutchRow } from '../clutches/clutch-table';

export const roundClockColumns = [
  'number',
  'start_tick',
  'freeze_time_end_tick',
  'end_tick',
  'end_officially_tick',
  'winner_side',
] as const;
type RoundClock = Pick<RoundRow, (typeof roundClockColumns)[number]>;

export const killColumns = [
  'id',
  'round_number',
  'tick',
  'frame',
  'killer_steam_id',
  'victim_steam_id',
  'killer_side',
  'victim_side',
  'is_killer_controlling_bot',
  'is_victim_controlling_bot',
  'weapon_name',
  'is_headshot',
] as const;
export const damageColumns = [
  'round_number',
  'tick',
  'attacker_steam_id',
  'victim_steam_id',
  'attacker_side',
  'victim_side',
  'is_attacker_controlling_bot',
  'is_victim_controlling_bot',
  'health_damage',
  'victim_health',
  'weapon_name',
] as const;

export function playingSide(side: number): side is PersonalStatsSide {
  return side === TeamNumber.T || side === TeamNumber.CT;
}

export function completedRound(round: RoundClock): boolean {
  return (
    Number.isInteger(round.number) &&
    round.number > 0 &&
    Number.isFinite(round.start_tick) &&
    Number.isFinite(round.end_tick) &&
    round.end_tick > round.start_tick &&
    playingSide(round.winner_side)
  );
}

export function liveStart(round: RoundClock): number {
  const freeze = round.freeze_time_end_tick;
  return freeze >= round.start_tick && freeze < round.end_tick ? freeze : round.start_tick;
}

export function officialEnd(round: RoundClock): number {
  const official = round.end_officially_tick;
  return Number.isFinite(official) && official > round.end_tick ? official : round.end_tick;
}

/** Post-win events count for the scoreboard, but never for openings, trade windows or RWS. */
export function recordedTick(round: RoundClock, tick: number): boolean {
  return tick >= liveStart(round) && tick <= officialEnd(round);
}

export function enemyKill(kill: Pick<KillRow, 'killer_side' | 'victim_side' | 'killer_steam_id' | 'victim_steam_id'>) {
  return (
    playingSide(kill.killer_side) &&
    playingSide(kill.victim_side) &&
    kill.killer_side !== kill.victim_side &&
    kill.killer_steam_id !== kill.victim_steam_id
  );
}

export function actualDamage(event: Pick<DamageRow, 'health_damage' | 'victim_health'>): number {
  if (!Number.isFinite(event.health_damage) || !Number.isFinite(event.victim_health)) return 0;
  return Math.max(0, Math.min(event.health_damage, event.victim_health));
}

type TimedEvent = { tick: number; frame?: number; id?: string | number };
export function compareEvents(a: TimedEvent, b: TimedEvent): number {
  return (
    a.tick - b.tick ||
    (a.frame ?? 0) - (b.frame ?? 0) ||
    String(a.id).localeCompare(String(b.id), undefined, { numeric: true })
  );
}

type InMatch = { match_checksum?: string };
type PlayerRound = InMatch & { round_number: number; player_steam_id: string; player_side: PersonalStatsSide };
type EventInput = {
  rounds: (RoundClock & InMatch)[];
  kills: (Pick<KillRow, (typeof killColumns)[number]> &
    Partial<Pick<KillRow, 'assister_steam_id' | 'assister_side' | 'is_assister_controlling_bot'>> &
    InMatch)[];
  damages: (Pick<DamageRow, (typeof damageColumns)[number]> & InMatch)[];
  shots?: (Pick<ShotRow, 'tick' | 'round_number' | 'player_side' | 'player_steam_id' | 'is_player_controlling_bot'> &
    InMatch)[];
  blinds?: PlayerBlindRow[];
  clutches?: ClutchRow[];
  plants?: BombPlantedRow[];
  defuses?: (Pick<BombDefusedRow, 'tick' | 'round_number' | 'defuser_steam_id' | 'is_defuser_controlling_bot'> &
    InMatch)[];
};

/** A disconnect can drop the last economy row. Recover only a directly observed, unambiguous side.
 * Single-match projected inputs omit match_checksum; the duel list reads multiple matches at once.
 */
export function combatParticipation(input: EventInput, steamId?: string): PlayerRound[] {
  const keys = new Map<string, RoundClock>();
  // Personal statistics project round clocks without a checksum but retain full objective rows.
  const scoped = input.rounds.some((round) => round.match_checksum !== undefined);
  for (const round of input.rounds) {
    if (completedRound(round)) keys.set(`${round.match_checksum ?? ''}:${round.number}`, round);
  }
  const players = new Map<string, PlayerRound | null>();
  function observe(
    event: InMatch & { round_number: number; tick: number },
    id: string,
    side: number,
    controlled: boolean,
    liveOnly = false,
  ) {
    if (controlled || (steamId && id !== steamId) || !playingSide(side) || !/^\d{17}$/.test(id)) return;
    const roundKey = `${scoped ? (event.match_checksum ?? '') : ''}:${event.round_number}`;
    const round = keys.get(roundKey);
    if (!round || !recordedTick(round, event.tick) || (liveOnly && event.tick > round.end_tick)) return;
    const key = `${roundKey}:${id}`;
    const previous = players.get(key);
    if (previous === undefined) {
      players.set(key, {
        match_checksum: event.match_checksum,
        round_number: event.round_number,
        player_steam_id: id,
        player_side: side,
      });
    } else if (previous?.player_side !== side) players.set(key, null);
  }
  for (const event of input.kills) {
    observe(event, event.killer_steam_id, event.killer_side, event.is_killer_controlling_bot);
    observe(event, event.victim_steam_id, event.victim_side, event.is_victim_controlling_bot);
    if (
      event.assister_steam_id &&
      event.assister_side === event.killer_side &&
      event.assister_steam_id !== event.killer_steam_id &&
      event.assister_steam_id !== event.victim_steam_id &&
      enemyKill(event)
    ) {
      observe(event, event.assister_steam_id, event.assister_side, event.is_assister_controlling_bot === true);
    }
  }
  for (const event of input.damages) {
    if (!actualDamage(event)) continue;
    observe(event, event.attacker_steam_id, event.attacker_side, event.is_attacker_controlling_bot);
    observe(event, event.victim_steam_id, event.victim_side, event.is_victim_controlling_bot);
  }
  for (const event of input.shots ?? []) {
    observe(event, event.player_steam_id, event.player_side, event.is_player_controlling_bot);
  }
  // A player may participate without firing or taking damage. Only use positive,
  // observed events. In particular, don't infer participation from a team win.
  for (const event of input.blinds ?? []) {
    if (!Number.isFinite(event.duration) || event.duration <= 0) continue;
    observe(event, event.flasher_steam_id, event.flasher_side, event.is_flasher_controlling_bot);
    observe(event, event.flashed_steam_id, event.flashed_side, event.is_flashed_controlling_bot);
  }
  for (const event of input.clutches ?? []) {
    if (Number.isInteger(event.opponent_count) && event.opponent_count > 0)
      observe(event, event.clutcher_steam_id, event.side, false, true);
  }
  for (const event of input.plants ?? []) {
    observe(event, event.planter_steam_id, TeamNumber.T, event.is_planter_controlling_bot, true);
  }
  for (const event of input.defuses ?? []) {
    observe(event, event.defuser_steam_id, TeamNumber.CT, event.is_defuser_controlling_bot, true);
  }
  return [...players.values()].filter((entry): entry is PlayerRound => entry !== null);
}

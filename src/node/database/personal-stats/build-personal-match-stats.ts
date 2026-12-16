import { GameMode, RoundEndReason, TeamNumber, WeaponName } from 'csdm/common/types/counter-strike';
import type {
  PersonalMatchStats,
  PersonalRoundStats,
  PersonalStatsSide,
  PersonalWeaponStats,
} from 'csdm/common/types/personal-stats';
import type { DemoRow } from '../demos/demo-table';
import type { MatchRow } from '../matches/match-table';
import type { RoundRow } from '../rounds/round-table';
import type { KillRow } from '../kills/kill-table';
import type { DamageRow } from '../damages/damage-table';
import type { PlayerEconomyRow } from '../player-economies/player-economy-table';
import type { ClutchRow } from '../clutches/clutch-table';
import type { PlayerBlindRow } from '../player-blinds/player-blind-table';
import type { BombPlantedRow } from '../bomb-planted/bomb-planted-table';
import type { BombDefusedRow } from '../bomb-defused/bomb-defused-table';
import type { ShotRow } from '../shots/shot-table';

import {
  actualDamage,
  compareEvents,
  completedRound,
  enemyKill,
  liveStart,
  playingSide,
  recordedTick,
  combatParticipation,
  type roundClockColumns,
  type damageColumns,
  type killColumns,
} from './combat-events';

export type PersonalMatchInput = {
  demo: Pick<DemoRow, 'checksum' | 'date' | 'map_name' | 'source' | 'build_number' | 'tickrate'>;
  match: Pick<MatchRow, 'winner_name' | 'game_mode_str' | 'max_rounds'> & Partial<Pick<MatchRow, 'shot_count'>>;
  players: { steam_id: string; name: string; team_name: string }[];
  rounds: Pick<
    RoundRow,
    (typeof roundClockColumns)[number] | 'team_a_name' | 'team_b_name' | 'team_a_score' | 'team_b_score' | 'end_reason'
  >[];
  economies: Pick<
    PlayerEconomyRow,
    'round_number' | 'player_side' | 'player_steam_id' | 'type' | 'equipment_value' | 'money_spent'
  >[];
  kills: Pick<
    KillRow,
    | (typeof killColumns)[number]
    | 'is_assister_controlling_bot'
    | 'assister_side'
    | 'assister_steam_id'
    | 'is_assisted_flash'
  >[];
  damages: Pick<DamageRow, (typeof damageColumns)[number]>[];
  shots: Pick<
    ShotRow,
    'round_number' | 'player_side' | 'player_steam_id' | 'is_player_controlling_bot' | 'weapon_name' | 'tick'
  >[];
  clutches: ClutchRow[];
  blinds: PlayerBlindRow[];
  plants: BombPlantedRow[];
  defuses: BombDefusedRow[];
};

type Round = PersonalMatchInput['rounds'][number];
type Economy = PersonalMatchInput['economies'][number];
type Participant = Pick<Economy, 'player_side' | 'player_steam_id' | 'round_number'> & Partial<Economy>;

function emptyRound(round: Round, economy: Participant): PersonalRoundStats {
  return {
    roundNumber: round.number,
    startTick: liveStart(round),
    roundEndTick: round.end_tick,
    tradeEligibleDeaths: 0,
    openingKillTick: null,
    openingDeathTick: null,
    deathTick: null,
    teamFlashTick: null,
    clutchTick: null,
    side: economy.player_side as PersonalStatsSide,
    won: round.winner_side === economy.player_side,
    kills: 0,
    deaths: 0,
    assists: 0,
    headshotKills: 0,
    damage: 0,
    utilityDamage: 0,
    friendlyDamage: 0,
    flashAssists: 0,
    tradeKills: 0,
    tradedDeaths: 0,
    openingKill: false,
    openingDeath: false,
    survived: true,
    kast: false,
    clutchOpponents: null,
    clutchWon: false,
    bombPlants: 0,
    bombDefuses: 0,
    flashesThrown: 0,
    smokesThrown: 0,
    heThrown: 0,
    fireThrown: 0,
    decoysThrown: 0,
    enemiesFlashed: 0,
    enemyBlindSeconds: 0,
    teammatesFlashed: 0,
    economyType: economy.type ?? null,
    equipmentValue:
      economy.equipment_value !== undefined && Number.isFinite(economy.equipment_value) && economy.equipment_value >= 0
        ? economy.equipment_value
        : null,
    moneySpent:
      economy.money_spent !== undefined && Number.isFinite(economy.money_spent) && economy.money_spent >= 0
        ? economy.money_spent
        : null,
    rws: null,
    weapons: [],
  };
}

function weaponStats(round: PersonalRoundStats, weapon: string): PersonalWeaponStats {
  let stats = round.weapons.find((item) => item.weapon === weapon);
  if (!stats) {
    stats = { weapon, kills: 0, headshotKills: 0, damage: 0, shots: 0 };
    round.weapons.push(stats);
  }
  return stats;
}

/** Public FACEIT 2025 RWS rules. Unspecified zero-damage rounds stay missing, never fabricated as zero. */
export function calculateRoundWinShare(
  won: boolean,
  damage: number,
  teamDamage: number,
  objectiveWinner: boolean,
  hasObjective: boolean,
  objectiveKnown = true,
): number | null {
  if (!won) return 0;
  if (
    !Number.isFinite(damage) ||
    damage < 0 ||
    damage > teamDamage ||
    teamDamage <= 0 ||
    !Number.isFinite(teamDamage) ||
    (hasObjective && !objectiveKnown)
  )
    return null;
  return ((hasObjective ? 70 : 100) * Math.max(0, damage)) / teamDamage + (hasObjective && objectiveWinner ? 30 : 0);
}

const ratingModes = new Set<GameMode>([GameMode.Premier, GameMode.Competitive, GameMode.Scrimmage5V5]);
const incompatibleRatingModes = new Set<GameMode>([
  GameMode.Scrimmage2V2,
  GameMode.Deathmatch,
  GameMode.GunGameProgressive,
  GameMode.GunGameBomb,
  GameMode.CoOperative,
  GameMode.CoOperativeMission,
  GameMode.Skirmish,
  GameMode.Survival,
]);

/** Rebuild only during per-demo cache generation, never on every dashboard request. */
export function buildPersonalMatchStats(input: PersonalMatchInput): PersonalMatchStats[] {
  const { demo, match } = input;
  const roundMap = new Map<number, Round>();
  for (const round of input.rounds) {
    if (completedRound(round)) roundMap.set(round.number, round);
  }
  const rounds = [...roundMap.values()].sort((a, b) => a.number - b.number);
  const players = new Map<string, PersonalMatchStats>();
  const facts = new Map<number, Map<string, PersonalRoundStats>>();
  const finalRound = rounds.at(-1);
  for (const player of input.players) {
    if (!/^\d{17}$/.test(player.steam_id)) continue;
    const knownWinner = Boolean(
      match.winner_name && finalRound && [finalRound.team_a_name, finalRound.team_b_name].includes(match.winner_name),
    );
    const knownPlayerTeam = Boolean(
      finalRound && [finalRound.team_a_name, finalRound.team_b_name].includes(player.team_name),
    );
    const tied = Boolean(
      !match.winner_name &&
      finalRound &&
      finalRound.team_a_score === finalRound.team_b_score &&
      match.max_rounds > 0 &&
      finalRound.team_a_score + finalRound.team_b_score >= match.max_rounds,
    );
    players.set(player.steam_id, {
      checksum: demo.checksum,
      steamId: player.steam_id,
      name: player.name,
      date: demo.date.toISOString(),
      mapName: demo.map_name,
      source: demo.source,
      gameMode: match.game_mode_str,
      buildNumber: demo.build_number,
      tickrate: demo.tickrate,
      result:
        knownWinner && knownPlayerTeam
          ? match.winner_name === player.team_name
            ? 'win'
            : 'loss'
          : tied
            ? 'tie'
            : 'unknown',
      ratingEligible: ratingModes.has(match.game_mode_str),
      ratingEligibilityBasis: ratingModes.has(match.game_mode_str) ? 'mode' : null,
      demoRoundCount: rounds.length,
      rounds: [],
    });
  }
  // Multiple snapshots can exist after reconnects. An ambiguous side cannot establish participation.
  const snapshots = new Map<string, Participant | null>();
  for (const economy of input.economies) {
    if (
      !playingSide(economy.player_side) ||
      !players.has(economy.player_steam_id) ||
      !roundMap.has(economy.round_number)
    )
      continue;
    const key = `${economy.round_number}:${economy.player_steam_id}`;
    const previous = snapshots.get(key);
    if (previous === undefined) snapshots.set(key, economy);
    else if (previous?.player_side !== economy.player_side) snapshots.set(key, null);
  }
  if (snapshots.size < players.size * rounds.length) {
    for (const observed of combatParticipation(input)) {
      const key = `${observed.round_number}:${observed.player_steam_id}`;
      if (!snapshots.has(key)) snapshots.set(key, observed);
    }
  }
  for (const economy of snapshots.values()) {
    if (!economy) continue;
    const round = roundMap.get(economy.round_number);
    const player = players.get(economy.player_steam_id);
    if (!round || !player || !playingSide(economy.player_side)) continue;
    let participants = facts.get(round.number);
    if (!participants) {
      participants = new Map();
      facts.set(round.number, participants);
    }
    // A recovered player gets the observed events but no invented spend or equipment values.
    const stats = emptyRound(round, economy);
    if (match.shot_count !== undefined && match.shot_count !== input.shots.length) stats.shotsIncomplete = true;
    participants.set(economy.player_steam_id, stats);
    player.rounds.push(stats);
  }
  function getFact(roundNumber: number, steamId: string, tick: number, side?: number) {
    const round = roundMap.get(roundNumber);
    if (!round || !recordedTick(round, tick)) return undefined;
    const fact = facts.get(roundNumber)?.get(steamId);
    return side === undefined || side === fact?.side ? fact : undefined;
  }
  const rwsDamage = new Map<number, Map<string, number>>();
  const winningTeamDamage = new Map<number, number>();
  for (const event of input.damages) {
    if (
      !playingSide(event.attacker_side) ||
      !playingSide(event.victim_side) ||
      event.attacker_steam_id === event.victim_steam_id
    )
      continue;
    const definition = roundMap.get(event.round_number);
    const damage = actualDamage(event);
    if (!definition || !recordedTick(definition, event.tick) || !damage) continue;
    const round = !event.is_attacker_controlling_bot
      ? getFact(event.round_number, event.attacker_steam_id, event.tick, event.attacker_side)
      : undefined;
    const enemy = event.attacker_side !== event.victim_side;
    if (round) {
      if (enemy) {
        round.damage += damage;
        round.firstDamageTick = Math.min(round.firstDamageTick ?? event.tick, event.tick);
        weaponStats(round, event.weapon_name).damage += damage;
        if (
          [WeaponName.HEGrenade, WeaponName.Molotov, WeaponName.Incendiary].includes(
            event.weapon_name as typeof WeaponName.HEGrenade,
          )
        ) {
          round.utilityDamage += damage;
          round.utilityDamageTick = Math.min(round.utilityDamageTick ?? event.tick, event.tick);
        }
      } else round.friendlyDamage += damage;
    }
    if (enemy && event.attacker_side === definition.winner_side && event.tick <= definition.end_tick) {
      // Include all winning teammates in the denominator, including bots; never redistribute their share to humans.
      winningTeamDamage.set(event.round_number, (winningTeamDamage.get(event.round_number) ?? 0) + damage);
      const byPlayer = rwsDamage.get(event.round_number) ?? new Map<string, number>();
      if (round) byPlayer.set(event.attacker_steam_id, (byPlayer.get(event.attacker_steam_id) ?? 0) + damage);
      rwsDamage.set(event.round_number, byPlayer);
    }
  }
  const orderedKills = input.kills
    .filter((kill) => {
      const round = roundMap.get(kill.round_number);
      return round && recordedTick(round, kill.tick);
    })
    .sort(compareEvents);
  const openingRounds = new Set<number>();
  const deadPlayers = new Set<string>();
  let repeatedDeath = false;
  type PendingDeath = { tick: number; side: number; victimId: string; victim?: PersonalRoundStats };
  const pending = new Map<string, PendingDeath[]>();
  const validRate = Number.isFinite(demo.tickrate) && demo.tickrate > 0;
  for (const kill of orderedKills) {
    const victim = !kill.is_victim_controlling_bot
      ? getFact(kill.round_number, kill.victim_steam_id, kill.tick, kill.victim_side)
      : undefined;
    const victimKey = `${kill.round_number}:${kill.victim_steam_id}`;
    const killerKey = `${kill.round_number}:${kill.killer_steam_id}`;
    // Consume the victim's outstanding trades even on a suicide/team death: a later life cannot settle them.
    const previous = !kill.is_victim_controlling_bot ? pending.get(victimKey) : undefined;
    if (!kill.is_victim_controlling_bot && /^\d{17}$/.test(kill.victim_steam_id)) {
      pending.delete(victimKey);
      if (deadPlayers.has(victimKey)) repeatedDeath = true;
      deadPlayers.add(victimKey);
    }
    // All deaths count for K/D and survival, including suicide, world and friendly fire.
    if (victim) {
      victim.deaths++;
      victim.survived = false;
      victim.deathTick ??= kill.tick;
    }
    if (!enemyKill(kill)) continue;
    const killer = !kill.is_killer_controlling_bot
      ? getFact(kill.round_number, kill.killer_steam_id, kill.tick, kill.killer_side)
      : undefined;
    const assister =
      !kill.is_assister_controlling_bot &&
      kill.assister_side === kill.killer_side &&
      kill.assister_steam_id !== kill.killer_steam_id &&
      kill.assister_steam_id !== kill.victim_steam_id
        ? getFact(kill.round_number, kill.assister_steam_id, kill.tick, kill.assister_side)
        : undefined;
    if (killer) {
      killer.kills++;
      (killer.killTicks ??= []).push(kill.tick);
      killer.firstKillTick ??= kill.tick;
      killer.lastKillTick = kill.tick;
      if (kill.weapon_name === WeaponName.Knife) killer.knifeKillTick ??= kill.tick;
      if (kill.weapon_name === WeaponName.AWP) killer.awpKillTick ??= kill.tick;
      if ([WeaponName.HEGrenade, WeaponName.Molotov, WeaponName.Incendiary].some((name) => name === kill.weapon_name))
        killer.utilityKillTick ??= kill.tick;
      killer.headshotKills += Number(Boolean(kill.is_headshot));
      const weapon = weaponStats(killer, kill.weapon_name);
      weapon.kills++;
      weapon.headshotKills += Number(Boolean(kill.is_headshot));
    }
    if (victim) (victim.enemyDeathTicks ??= []).push(kill.tick);
    if (assister) {
      assister.assists++;
      if (kill.is_assisted_flash) {
        assister.flashAssists++;
        assister.flashAssistTick ??= kill.tick;
      }
    }
    if (kill.tick > roundMap.get(kill.round_number)!.end_tick) continue;
    if (!openingRounds.has(kill.round_number)) {
      openingRounds.add(kill.round_number);
      if (killer) {
        killer.openingKill = true;
        killer.openingKillTick = kill.tick;
      }
      if (victim) {
        victim.openingDeath = true;
        victim.openingDeathTick = kill.tick;
      }
    }
    // A live teammate must eliminate the same identifiable opponent, never a controller, world or self.
    if (
      !validRate ||
      kill.is_killer_controlling_bot ||
      kill.is_victim_controlling_bot ||
      !/^\d{17}$/.test(kill.killer_steam_id) ||
      !/^\d{17}$/.test(kill.victim_steam_id) ||
      deadPlayers.has(killerKey)
    )
      continue;
    let trade = false;
    for (const earlier of previous ?? []) {
      if (
        earlier.side !== kill.killer_side ||
        earlier.victimId === kill.killer_steam_id ||
        kill.tick - earlier.tick > 5 * demo.tickrate
      )
        continue;
      trade = true;
      if (earlier.victim) {
        earlier.victim.tradedDeaths++;
        (earlier.victim.tradedDeathTicks ??= []).push(earlier.tick);
      }
    }
    if (trade && killer) {
      killer.tradeKills++;
      killer.tradeKillTick ??= kill.tick;
    }
    const roster = facts.get(kill.round_number);
    const teammateAlive =
      roster && [...roster.values()].some((player) => player.side === kill.victim_side && player.survived);
    if (!teammateAlive) continue;
    if (victim) {
      victim.tradeEligibleDeaths = (victim.tradeEligibleDeaths ?? 0) + 1;
      (victim.tradeEligibleDeathTicks ??= []).push(kill.tick);
    }
    // Each original death may be traded once. One response can trade several teammates but is still one kill.
    const outstanding = pending.get(killerKey) ?? [];
    outstanding.push({ tick: kill.tick, side: kill.victim_side, victimId: kill.victim_steam_id, victim });
    pending.set(killerKey, outstanding);
  }
  for (const shot of input.shots) {
    const round = !shot.is_player_controlling_bot
      ? getFact(shot.round_number, shot.player_steam_id, shot.tick, shot.player_side)
      : undefined;
    if (!round) continue;
    switch (shot.weapon_name) {
      case WeaponName.Flashbang:
        round.flashesThrown++;
        round.flashThrowTick = Math.min(round.flashThrowTick ?? shot.tick, shot.tick);
        break;
      case WeaponName.Smoke:
        round.smokesThrown++;
        break;
      case WeaponName.HEGrenade:
        round.heThrown++;
        round.utilityThrowTick = Math.min(round.utilityThrowTick ?? shot.tick, shot.tick);
        break;
      case WeaponName.Molotov:
      case WeaponName.Incendiary:
        round.fireThrown++;
        round.utilityThrowTick = Math.min(round.utilityThrowTick ?? shot.tick, shot.tick);
        break;
      case WeaponName.Decoy:
        round.decoysThrown++;
        break;
      default:
        if (
          ![WeaponName.Knife, WeaponName.Bomb, WeaponName.World, WeaponName.Unknown].includes(
            shot.weapon_name as typeof WeaponName.Knife,
          )
        )
          weaponStats(round, shot.weapon_name).shots++;
        continue;
    }
    round.firstUtilityTick = Math.min(round.firstUtilityTick ?? shot.tick, shot.tick);
  }
  for (const blind of input.blinds) {
    const round = !blind.is_flasher_controlling_bot
      ? getFact(blind.round_number, blind.flasher_steam_id, blind.tick, blind.flasher_side)
      : undefined;
    if (
      !round ||
      !playingSide(blind.flashed_side) ||
      !playingSide(blind.flasher_side) ||
      blind.flasher_steam_id === blind.flashed_steam_id ||
      !Number.isFinite(blind.duration) ||
      blind.duration <= 0
    )
      continue;
    if (blind.flasher_side !== blind.flashed_side) {
      round.enemyBlindSeconds += blind.duration;
      if (blind.duration > 1) {
        round.enemiesFlashed++;
        round.enemyFlashTick = Math.min(round.enemyFlashTick ?? blind.tick, blind.tick);
      }
    } else if (blind.duration > 1) {
      round.teammatesFlashed++;
      round.teamFlashTick = Math.min(round.teamFlashTick ?? blind.tick, blind.tick);
    }
  }
  for (const clutch of input.clutches.toSorted((a, b) => a.tick - b.tick)) {
    const round = getFact(clutch.round_number, clutch.clutcher_steam_id, clutch.tick, clutch.side);
    if (
      round &&
      round.clutchOpponents === null &&
      Number.isInteger(clutch.opponent_count) &&
      clutch.opponent_count > 0 &&
      clutch.tick <= roundMap.get(clutch.round_number)!.end_tick
    ) {
      round.clutchOpponents = clutch.opponent_count;
      round.clutchWon = clutch.won;
      round.clutchTick = clutch.tick;
    }
  }
  const objectivePlayers = new Map<number, string>();
  function objective(roundNumber: number, tick: number, steamId: string, controlled: boolean, planted: boolean) {
    const definition = roundMap.get(roundNumber);
    if (!definition || tick < liveStart(definition) || tick > definition.end_tick || !Number.isFinite(tick)) return;
    const side = planted ? TeamNumber.T : TeamNumber.CT;
    const reason = planted ? RoundEndReason.TargetBombed : RoundEndReason.BombDefused;
    const round = controlled ? undefined : getFact(roundNumber, steamId, tick, side);
    if (round) {
      if (planted) {
        round.bombPlants = 1;
        round.plantTick = Math.min(round.plantTick ?? tick, tick);
      } else {
        round.bombDefuses = 1;
        round.defuseTick = Math.min(round.defuseTick ?? tick, tick);
      }
    }
    if (definition.end_reason === reason && (controlled || round || steamId === '0')) {
      objectivePlayers.set(roundNumber, controlled ? '' : steamId);
    }
  }
  for (const plant of input.plants) {
    objective(plant.round_number, plant.tick, plant.planter_steam_id, plant.is_planter_controlling_bot, true);
  }
  for (const defuse of input.defuses) {
    objective(defuse.round_number, defuse.tick, defuse.defuser_steam_id, defuse.is_defuser_controlling_bot, false);
  }
  const rosters = Array.from(facts.values(), (participants) => ({
    t: [...participants.values()].filter((round) => round.side === TeamNumber.T).length,
    ct: [...participants.values()].filter((round) => round.side === TeamNumber.CT).length,
  }));
  const overcrowded = rosters.some((roster) => roster.t > 5 || roster.ct > 5);
  const respawnEvidence =
    repeatedDeath ||
    [...players.values()].some((player) => player.rounds.some((round) => round.deaths > 1 || round.kills > 5));
  const standardLength =
    [24, 30].includes(match.max_rounds) ||
    Boolean(finalRound && Math.max(finalRound.team_a_score, finalRound.team_b_score) >= 13);
  // Third-party servers may record Casual even for a standard 5v5 match. Retain that metadata,
  // but allow an explicitly documented structural fallback rather than silently dropping its rating.
  const observed5v5 =
    rounds.length >= 5 && rosters.some((roster) => roster.t === 5 && roster.ct === 5) && standardLength;
  const ratingBasis =
    incompatibleRatingModes.has(match.game_mode_str) || overcrowded || respawnEvidence
      ? null
      : ratingModes.has(match.game_mode_str)
        ? 'mode'
        : observed5v5
          ? 'observed-5v5'
          : null;
  for (const player of players.values()) {
    player.rounds.sort((a, b) => a.roundNumber - b.roundNumber);
    player.ratingEligibilityBasis = ratingBasis;
    player.ratingEligible = ratingBasis !== null;
    for (const round of player.rounds) {
      const definition = roundMap.get(round.roundNumber)!;
      round.kast = round.kills > 0 || round.assists > 0 || round.survived || round.tradedDeaths > 0;
      const objective = [RoundEndReason.TargetBombed, RoundEndReason.BombDefused].includes(
        definition.end_reason as typeof RoundEndReason.TargetBombed,
      );
      round.rws = calculateRoundWinShare(
        round.won,
        rwsDamage.get(round.roundNumber)?.get(player.steamId) ?? 0,
        winningTeamDamage.get(round.roundNumber) ?? 0,
        objectivePlayers.get(round.roundNumber) === player.steamId,
        objective,
        objectivePlayers.has(round.roundNumber),
      );
    }
  }
  return [...players.values()].sort((a, b) => a.steamId.localeCompare(b.steamId));
}

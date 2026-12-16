import { DemoSource, EconomyType, GameMode, TeamNumber } from 'csdm/common/types/counter-strike';
import type { PersonalMatchStats, PersonalRoundStats } from 'csdm/common/types/personal-stats';

export const steamId = '76561198000000001';
export function round(roundNumber: number, changes: Partial<PersonalRoundStats> = {}): PersonalRoundStats {
  return {
    roundNumber,
    startTick: roundNumber * 1000,
    openingKillTick: null,
    openingDeathTick: null,
    deathTick: null,
    teamFlashTick: null,
    clutchTick: null,
    side: TeamNumber.T,
    won: true,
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
    kast: true,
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
    economyType: EconomyType.Full,
    equipmentValue: 4000,
    moneySpent: 1000,
    rws: 20,
    weapons: [],
    ...changes,
  };
}

export function match(
  checksum: string,
  rounds: PersonalRoundStats[],
  changes: Partial<PersonalMatchStats> = {},
): PersonalMatchStats {
  return {
    checksum,
    steamId,
    name: 'Fixture',
    date: '2026-01-01T12:00:00.000Z',
    mapName: 'de_inferno',
    source: DemoSource.PerfectWorld,
    gameMode: GameMode.Casual,
    buildNumber: 1,
    tickrate: 64,
    result: 'win',
    ratingEligible: true,
    ratingEligibilityBasis: 'observed-5v5',
    demoRoundCount: rounds.length,
    rounds,
    ...changes,
  };
}

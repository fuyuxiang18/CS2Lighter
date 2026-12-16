import { describe, expect, it } from 'vite-plus/test';
import type { DirectKill, DirectRound, DirectSummary } from 'csdm/common/types/direct-review';
import { getDirectRoundStats, getDirectStats } from './stats';

function kill(tick: number, killer: string, victim: string, assister = '', headshot = false): DirectKill {
  return { tick, killer, victim, assister, headshot };
}

function round(kills: DirectKill[], overrides: Partial<DirectRound> = {}): DirectRound {
  return {
    number: 1,
    startTick: 0,
    decisionTick: 900,
    endTick: 1000,
    winner: 'CT',
    players: [
      { id: 'a', side: 'CT', damage: 90 },
      { id: 'b', side: 'CT', damage: 0 },
      { id: 'c', side: 'CT', damage: 0 },
      { id: 'x', side: 'T', damage: 0 },
      { id: 'y', side: 'T', damage: 0 },
    ],
    kills,
    ...overrides,
  };
}

function match(...rounds: DirectRound[]): DirectSummary {
  return { mapName: 'de_test', tickRate: 64, players: [], rounds };
}

describe('direct round stats', () => {
  it('preserves event order on the same tick and counts only distinct allied assists', () => {
    const data = round([kill(35, 'b', 'y', 'y'), kill(33, 'b', 'x', 'a', true), kill(33, 'y', 'c', 'a')]);
    expect(getDirectRoundStats(data, 'a', 64)).toMatchObject({ assists: 1, kills: 0, kast: true });
    expect(getDirectRoundStats(data, 'b', 64)).toMatchObject({ kills: 2, assists: 0, headshots: 1, openingKills: 1 });
    expect(getDirectRoundStats(data, 'y', 64)).toMatchObject({ assists: 0, openingKills: 0 });
  });

  it.each(['', 'a', 'b'])('includes a non-enemy death by "%s" but excludes it from openings and kills', (killer) => {
    const data = round([kill(50, killer, 'a', 'c', true), kill(80, 'c', 'x')]);
    expect(getDirectRoundStats(data, 'a', 64)).toMatchObject({ deaths: 1, kills: 0, openingDeaths: 0, kast: false });
    expect(getDirectRoundStats(data, 'b', 64)).toMatchObject({ kills: 0, headshots: 0 });
    expect(getDirectRoundStats(data, 'c', 64)).toMatchObject({ assists: 0, openingKills: 1 });
  });

  it.each([
    [64, 320, 1],
    [64, 321, 0],
    [128, 640, 1],
    [128, 641, 0],
    [0, 1, 0],
  ])('uses the five second boundary at %i Hz for %i ticks', (rate, ticks, expected) => {
    const data = round([kill(50, 'x', 'a'), kill(50 + ticks, 'b', 'x')]);
    expect(getDirectRoundStats(data, 'a', rate)).toMatchObject({ tradedDeaths: expected, kast: !!expected });
    expect(getDirectRoundStats(data, 'b', rate)?.tradeKills).toBe(expected);
  });

  it('counts one response even when two losses were traded', () => {
    const data = round([kill(50, 'x', 'a'), kill(65, 'x', 'b'), kill(85, 'c', 'x')]);
    for (const id of ['a', 'b']) expect(getDirectRoundStats(data, id, 64)?.tradedDeaths).toBe(1);
    expect(getDirectRoundStats(data, 'c', 64)?.tradeKills).toBe(1);
  });

  it('keeps kills after the decision in K/D but stops the trade and opening windows', () => {
    const data = round([kill(900, 'x', 'a'), kill(901, 'b', 'x')]);
    expect(getDirectRoundStats(data, 'a', 64)).toMatchObject({ openingDeaths: 1, tradedDeaths: 0 });
    expect(getDirectRoundStats(data, 'b', 64)).toMatchObject({ kills: 1, tradeKills: 0 });
    expect(getDirectRoundStats(round([kill(901, 'b', 'x')]), 'b', 64)?.openingKills).toBe(0);
  });

  it('does not treat a posthumous kill as a trade', () => {
    const data = round([kill(5, 'y', 'b'), kill(10, 'x', 'a'), kill(20, 'b', 'x')]);
    expect(getDirectRoundStats(data, 'b', 64)).toMatchObject({ kills: 1, tradeKills: 0 });
    expect(getDirectRoundStats(data, 'a', 64)?.tradedDeaths).toBe(0);
  });
});

describe('combined direct stats', () => {
  it('uses player-round denominators across side changes and matches with different lengths', () => {
    const missing = round([], { players: [] });
    const changed = round([], { players: [{ id: 'a', side: 'T', damage: 0 }] });
    const data = [
      match(missing),
      match(round([kill(50, 'a', 'x', '', true)])),
      match(changed, missing, round([kill(50, 'x', 'a')], { winner: '' })),
    ];
    expect(getDirectStats(data, 'a')).toMatchObject({
      matches: 2,
      rounds: 3,
      kills: 1,
      deaths: 1,
      kd: 1,
      adr: 60,
      hsPercent: 100,
      wins: 1,
      winPercent: 50,
      openingPercent: 50,
    });
    expect(getDirectStats(data, 'a').kastPercent).toBeCloseTo(200 / 3);
  });
  it('leaves unavailable percentages and ratios empty', () => {
    expect(getDirectStats([match(round([]))], 'a')).toMatchObject({
      kd: null,
      hsPercent: null,
      openingPercent: null,
      kastPercent: 100,
    });
    expect(getDirectStats([match(round([]))], 'absent')).toMatchObject({
      matches: 0,
      rounds: 0,
      adr: null,
      winPercent: null,
      kastPercent: null,
    });
  });
});

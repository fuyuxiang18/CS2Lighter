import { describe, expect, it } from 'vite-plus/test';
import { DemoSource, EconomyType, GameMode, TeamNumber } from 'csdm/common/types/counter-strike';
import { buildMatchBrief } from './build-match-brief';
import { match, round } from './review-fixtures';

const earlier = '2026-01-01T19:59:59+08:00';
const openingWin = round(1, { openingKill: true, openingKillTick: 1200, kills: 1, damage: 90 });
const openingLoss = round(2, {
  won: false,
  openingDeath: true,
  openingDeathTick: 2150,
  deathTick: 2150,
  enemyDeathTicks: [2150],
  deaths: 1,
  survived: false,
});

describe('after-match baseline', () => {
  it('includes strictly earlier games of the same player, map, source, mode and known build', () => {
    const selected = match('current', [openingLoss]);
    const previous = match('past', [openingWin, round(2, { side: TeamNumber.CT })], { date: earlier });
    const result = buildMatchBrief(selected, [
      selected,
      previous,
      { ...previous, rounds: [openingWin] },
      { ...previous, checksum: 'current' },
      { ...previous, checksum: 'other', steamId: '76561198000000002' },
      { ...previous, checksum: 'map', mapName: 'de_mirage' },
      { ...previous, checksum: 'source', source: DemoSource.Valve },
      { ...previous, checksum: 'mode', gameMode: GameMode.Competitive },
      { ...previous, checksum: 'build', buildNumber: 2 },
      { ...previous, checksum: 'same', date: '2026-01-01T20:00:00+08:00' },
      { ...previous, checksum: 'future', date: '2026-01-01T08:00:00-05:00' },
      { ...previous, checksum: 'undated', date: '' },
    ]);
    expect(result.previous).toEqual({ matches: 1, adr: 45, openingKills: 1, openingAttempts: 1 });
    expect(result.metrics).toMatchObject({ roundCount: 1, openingDeaths: 1, adr: 0 });
    expect(result.rounds[0].lesson).toMatchObject({
      matches: 2,
      opportunities: 2,
      occurrences: 1,
      reference: { checksum: 'past' },
    });
    const unknown = buildMatchBrief({ ...selected, buildNumber: 0 }, [{ ...previous, buildNumber: 0 }]);
    expect(unknown.previous).toMatchObject({ matches: 0, adr: null });
    expect(unknown.rounds[0].lesson?.reference).toBeNull();
  });

  it('limits the baseline to the latest ten comparable games, using absolute timestamps', () => {
    const input = Array.from({ length: 12 }, (_, i) =>
      match(String(i), [round(1, { damage: i })], { date: new Date(Date.UTC(2025, 11, i + 1)).toISOString() }),
    );
    expect(buildMatchBrief(match('now', [round(1)]), input).previous).toMatchObject({ matches: 10, adr: 6.5 });
  });
});

describe('evidence and opposite examples', () => {
  it('compares the latest playable round in a tied match and skips broken time bounds', () => {
    const past = match(
      'past',
      [openingWin, { ...openingWin, roundNumber: 3 }, { ...openingWin, roundNumber: 4, startTick: -1 }],
      { date: earlier },
    );
    expect(buildMatchBrief(match('selected', [openingLoss]), [past]).rounds[0].lesson?.reference?.roundNumber).toBe(3);
  });
  it('keeps observed flashes visible but omits incomplete samples from rates', () => {
    const brief = buildMatchBrief(
      match('sample', [
        round(1, { teammatesFlashed: 1, teamFlashTick: 1100, shotsIncomplete: true }),
        round(2, { teammatesFlashed: 1, teamFlashTick: 2100 }),
        round(3, { enemiesFlashed: 1, enemyFlashTick: 3100 }),
      ]),
      [],
    );
    expect(brief.rounds[0].moments).toContainEqual({ kind: 'team-flash', tick: 1100 });
    expect(brief.rounds[0].lesson).toBeNull();
    expect(brief.rounds[1].lesson).toMatchObject({ occurrences: 1, opportunities: 2, reference: { roundNumber: 3 } });
  });
  it('aligns each player action to its own tick and prefers the same buy, then another match, on the same side', () => {
    const selected = match('current', [openingLoss, openingWin]);
    const eco = match('eco', [{ ...openingWin, economyType: EconomyType.Eco }], { date: earlier });
    const otherSide = match('ct', [{ ...openingWin, side: TeamNumber.CT }], { date: earlier });
    const previous = match('full', [{ ...openingWin, openingKillTick: 1300 }], { date: '2025-12-31T00:00:00Z' });
    const brief = buildMatchBrief(selected, [otherSide, eco, previous]);
    expect(brief.rounds[1]).toMatchObject({
      anchor: { kind: 'opening-death', tick: 2150 },
      moments: [{ kind: 'opening-death', tick: 2150 }],
      lesson: {
        category: 'opening-deaths',
        occurrences: 1,
        opportunities: 4,
        matches: 3,
        reference: { checksum: 'full', roundNumber: 1, anchor: { kind: 'opening-kill', tick: 1300 } },
      },
    });
    expect(buildMatchBrief(selected, [otherSide, eco]).rounds[1].lesson?.reference?.checksum).toBe('current');
  });

  it('compares a squandered opening only to another opening kill converted into a round win', () => {
    const now = match('current', [{ ...openingWin, won: false }, openingLoss, round(3)]);
    const brief = buildMatchBrief(now, [match('past', [openingWin], { date: earlier })]);
    expect(brief.rounds[0].lesson).toMatchObject({
      category: 'opening-advantage-lost',
      opportunities: 2,
      occurrences: 1,
      reference: { checksum: 'past', won: true, anchor: { kind: 'opening-kill', tick: 1200 } },
    });
  });

  it('only pairs equal-sized clutches at their start, and keeps a win as a positive highlight', () => {
    const now = match('now', [
      round(1, { clutchOpponents: 2, clutchTick: 1234, won: false }),
      round(2, { clutchOpponents: 1, clutchTick: 2345, clutchWon: true }),
      round(3, { clutchOpponents: 2, clutchTick: 3456, clutchWon: true }),
    ]);
    const { rounds } = buildMatchBrief(now, []);
    expect(rounds[0]).toMatchObject({
      anchor: { kind: 'clutch', tick: 1234 },
      lesson: {
        category: 'lost-clutches',
        opportunities: 2,
        occurrences: 1,
        reference: { roundNumber: 3, anchor: { kind: 'clutch', tick: 3456 } },
      },
    });
    expect(rounds[2].lesson).toBeNull();
  });

  it('requires an actual enemy blind for a replay, not merely a throw with no teammate blind', () => {
    const now = match('now', [
      round(1, { teammatesFlashed: 1, flashesThrown: 1, teamFlashTick: 1150 }),
      round(2, { flashesThrown: 1, firstUtilityTick: 2150, flashThrowTick: 2150 }),
      round(3, { enemiesFlashed: 1, flashesThrown: 1, enemyFlashTick: 3150 }),
    ]);
    const { rounds } = buildMatchBrief(now, []);
    expect(rounds[1].moments).toContainEqual({ kind: 'throw', tick: 2150 });
    expect(rounds[0]).toMatchObject({
      anchor: { kind: 'team-flash', tick: 1150 },
      lesson: {
        category: 'team-flashes',
        opportunities: 3,
        occurrences: 1,
        reference: { roundNumber: 3, anchor: { kind: 'enemy-flash', tick: 3150 } },
      },
    });
    expect(buildMatchBrief({ ...now, rounds: now.rounds.slice(0, 2) }, []).rounds[0].lesson?.reference).toBeNull();
  });

  it('excludes unsupported, legacy, and non-combat deaths from trade comparisons', () => {
    const death = (n: number) =>
      round(n, { deaths: 1, survived: false, deathTick: n * 1000 + 10, enemyDeathTicks: [n * 1000 + 10] });
    const { rounds } = buildMatchBrief(
      match('now', [
        { ...death(1), tradeEligibleDeaths: 1 },
        { ...death(2), tradeEligibleDeaths: 0 },
        death(3),
        round(4, { deaths: 1, survived: false, deathTick: 4030 }),
        { ...death(5), tradeEligibleDeaths: 1, tradedDeaths: 1 },
      ]),
      [],
    );
    expect(rounds[0].lesson).toMatchObject({
      category: 'untraded-deaths',
      opportunities: 2,
      occurrences: 1,
      reference: { roundNumber: 5, anchor: { kind: 'death', tick: 5010 } },
    });
    expect(rounds.slice(1).every((r) => !r.lesson)).toBe(true);
    expect(rounds[3].anchor).toEqual({ kind: 'other-death', tick: 4030 });
    expect(rounds[4].tradeCovered).toBe(true);
  });

  it('does not turn missing, malformed, or post-round timing into a lesson or reference', () => {
    const { rounds } = buildMatchBrief(
      match('now', [
        { ...openingWin, roundEndTick: 1199 },
        openingLoss,
        round(3, { openingDeath: true, openingDeathTick: 2999 }),
        round(4, { openingKill: true, openingKillTick: 4123.5 }),
        round(5, { clutchOpponents: 1, won: false }),
      ]),
      [],
    );
    expect(rounds[1].lesson?.reference).toBeNull();
    for (const r of rounds.slice(2)) {
      expect(r.lesson).toBeNull();
      expect(r.anchor).toEqual({ kind: 'start', tick: r.startTick });
    }
  });

  it('orders events, collapses redundant kill markers, and selects two distinct lessons plus a highlight', () => {
    const bright = round(4, {
      kills: 3,
      killTicks: [4200, 4250, 4600],
      openingKill: true,
      openingKillTick: 4200,
      tradeKills: 1,
      tradeKillTick: 4250,
      utilityDamageTick: 4070,
    });
    const { rounds, picks, metrics } = buildMatchBrief(
      match('now', [
        bright,
        openingLoss,
        round(1, { won: false, openingDeath: true, openingDeathTick: 1111 }),
        round(3, { teammatesFlashed: 1, flashesThrown: 1, teamFlashTick: 3333 }),
        bright,
      ]),
      [],
    );
    expect(rounds.map((r) => r.roundNumber)).toEqual([1, 2, 3, 4]);
    expect(metrics).toMatchObject({ roundCount: 4, kills: 3 });
    expect(rounds[3].moments).toEqual([
      { kind: 'utility', tick: 4070 },
      { kind: 'opening-kill', tick: 4200 },
      { kind: 'trade', tick: 4250 },
      { kind: 'kill', tick: 4600 },
    ]);
    expect(picks).toEqual([1, 3, 4]);
  });
});

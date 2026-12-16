import { describe, expect, it } from 'vite-plus/test';
import { TeamNumber } from 'csdm/common/types/counter-strike';
import type { ReviewPreview } from 'csdm/common/types/review-preview';
import type { RoundMoment, RoundScene, RoundPick } from 'csdm/common/types/review-workspace';
import { sceneRecording, sceneWindow, sharedInterval, selectReviewMoment } from './scene-window';

function scene(kind: RoundMoment['kind'], tick = 1024): RoundScene {
  return {
    checksum: 'abc',
    steamId: 'self',
    mapName: 'de_mirage',
    date: '2026-01-01',
    roundNumber: 4,
    won: true,
    side: TeamNumber.T,
    economyType: null,
    kills: 1,
    deaths: 0,
    damage: 100,
    tickrate: 64,
    startTick: 512,
    anchor: { tick, kind },
  };
}

function preview(tickrate: number, startTick: number, endTick: number): ReviewPreview {
  const player = {
    x: 0,
    y: 0,
    z: 0,
    yaw: 0,
    health: 100,
    isAlive: true,
    side: TeamNumber.CT,
    playerSteamId: 'self',
    playerName: 'Self',
  };
  return {
    tickrate,
    startTick,
    endTick,
    positions: [
      { ...player, tick: startTick },
      { ...player, tick: endTick },
    ],
  };
}

describe('review scene timing', () => {
  it('requests seven seconds before and four after an event, bounded by round start', () => {
    expect(sceneWindow(scene('kill'))).toEqual({ checksum: 'abc', roundNumber: 4, startTick: 576, endTick: 1280 });
    expect(sceneWindow(scene('opening-kill', 576))).toMatchObject({ startTick: 512, endTick: 832 });
    expect(sceneWindow(scene('start', 512))).toMatchObject({ startTick: 512, endTick: 1472 });
  });

  it('refuses to preview or queue invalid event times and tickrates', () => {
    const valid = scene('kill');
    for (const invalid of [
      scene('kill', 511),
      scene('kill', 512.5),
      { ...valid, startTick: -1 },
      ...[0, NaN, 257].map((tickrate) => ({ ...valid, tickrate })),
    ]) {
      expect(sceneWindow(invalid)).toBeNull();
      expect(sceneRecording(invalid)).toBeNull();
    }
  });

  it('intersects actual round bounds in seconds relative to each event', () => {
    const a = { anchor: 1024, preview: preview(64, 576, 1088) };
    const b = { anchor: 4096, preview: preview(128, 3776, 4608) };
    expect(sharedInterval([a])).toEqual({ start: -7, end: 1 });
    expect(sharedInterval([a, b])).toEqual({ start: -2.5, end: 1 });
    expect(sharedInterval([b, a])).toEqual({ start: -2.5, end: 1 });
  });

  it('requires recorded positions and a nonempty synchronized interval in every clip', () => {
    const clip = { anchor: 640, preview: preview(64, 640, 704) };
    expect(sharedInterval([])).toBeNull();
    expect(sharedInterval([clip, { anchor: 704, preview: clip.preview }])).toBeNull();
    expect(sharedInterval([clip, { anchor: 639, preview: clip.preview }])).toBeNull();
    expect(sharedInterval([clip, { anchor: 640, preview: { ...clip.preview, positions: [] } }])).toBeNull();
    expect(sharedInterval([{ anchor: 640, preview: preview(0, 640, 704) }])).toBeNull();
  });
});

describe('scene recording', () => {
  it('passes an exact opponent event only for combat', () => {
    for (const kind of ['kill', 'trade', 'opening-kill', 'opening-death', 'death'] as const) {
      const item = scene(kind);
      expect(sceneRecording(item)).toEqual({ ...sceneWindow(item), steamId: 'self', eventTick: 1024 });
    }
    for (const kind of [
      'other-death',
      'team-flash',
      'enemy-flash',
      'flash-assist',
      'clutch',
      'plant',
      'defuse',
      'start',
      'utility',
    ] as const) {
      const item = scene(kind);
      expect(sceneRecording(item)).toEqual({ ...sceneWindow(item), steamId: 'self', includeOpponent: false });
    }
  });
});
describe('selectReviewMoment', () => {
  const flash = scene('team-flash', 1100);
  const trade = scene('trade', 1200);
  const round: RoundPick = {
    ...flash,
    kills: 1,
    moments: [flash.anchor, trade.anchor, { kind: 'clutch', tick: 1200 }],
    lesson: { category: 'team-flashes', matches: 1, opportunities: 3, occurrences: 1, reference: scene('enemy-flash') },
    clutchOpponents: 1,
    clutchWon: false,
    flashAssists: 0,
    tradeKills: 1,
    openingKill: false,
    openingDeath: false,
    tradeCovered: false,
  };
  it('keeps the comparison only when its exact event is selected', () => {
    const selected = selectReviewMoment(round, 1200, null);
    expect(selected.anchor).toEqual(trade.anchor);
    expect(selected.lesson).toBeNull();
    expect(sceneRecording(selected)?.eventTick).toBe(1200);
    expect(selectReviewMoment(round, 1100, null)).toBe(round);
    expect(round.lesson?.reference?.anchor.kind).toBe('enemy-flash');
  });
  it('resolves a topic or an explicit moment even with coinciding ticks and rejects missing events', () => {
    expect(selectReviewMoment(round, 1200, null, 'clutch').anchor.kind).toBe('clutch');
    expect(selectReviewMoment(round, 0, 'lost-clutches').anchor.kind).toBe('clutch');
    expect(selectReviewMoment(round, 0, 'team-flashes')).toBe(round);
    expect(selectReviewMoment(round, 9999, 'constructor')).toBe(round);
    expect(selectReviewMoment(round, 1200, null, 'death')).toBe(round);
  });
});

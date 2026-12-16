import { describe, expect, it } from 'vite-plus/test';
import type { DirectFile, DirectFrame, DirectRound, DirectSummary } from 'csdm/common/types/direct-review';
import {
  describeRounds,
  distinctMatches,
  fileLocation,
  fileName,
  filterRounds,
  leadIn,
  matchExternalDemo,
  recordedFrame,
  retainUnchanged,
  type OpenFile,
} from './direct-session';

const start: DirectRound = {
  number: 1,
  startTick: 100,
  endTick: 500,
  decisionTick: 400,
  winner: 'CT',
  players: [
    { id: '1', side: 'CT', damage: 56 },
    { id: '2', side: 'T', damage: 100 },
    { id: '3', side: 'CT', damage: 0 },
    { id: '4', side: 'T', damage: 0 },
  ],
  kills: [
    { killer: '2', victim: '3', assister: '', tick: 160, headshot: false },
    { killer: '1', victim: '2', assister: '', tick: 220, headshot: false },
    { killer: '1', victim: '4', assister: '', tick: 300, headshot: true },
  ],
};
const summary: DirectSummary = {
  players: [],
  mapName: 'de_inferno',
  tickRate: 64,
  rounds: [
    start,
    { ...start, number: 2, kills: [{ ...start.kills[0], victim: '1' }] },
    { ...start, number: 3, kills: [{ ...start.kills[1], tick: 480 }] },
    { ...start, number: 4, players: start.players.slice(1), kills: [] },
  ],
};

function fixture(id: string, contentId: string, extra: Partial<DirectFile> = {}): OpenFile {
  return {
    file: { id, path: 'D:/games/demo.dem', size: 12345, modified: 1, cached: false, ...extra },
    result: { summary, contentId, cached: false, cacheBytes: 512 },
  };
}

describe('direct review library', () => {
  const dem = fixture('a', 'a');
  const zip = fixture('b', 'a', { path: 'D:\\games\\pack.zip', entry: 'inside/example.dem' });
  const other = fixture('c', 'b', { path: 'D:/games/other.dem' });
  it('only opens an exact previously authorized path on a shell launch', () => {
    const files = [dem.file, zip.file, other.file];
    expect(matchExternalDemo(files, 'd:\\Games\\DEMO.DEM')).toBe(dem.file);
    expect(matchExternalDemo(files, 'D:/elsewhere/demo.dem')).toBeUndefined();
    expect(matchExternalDemo(files, 'D:/games/../outside/demo.dem')).toBeUndefined();
    expect(matchExternalDemo(files, zip.file.path)).toBeUndefined();
  });
  it('identifies a demo inside an archive without using the archive name as the match', () => {
    expect(fileName(zip.file)).toBe('example.dem');
    expect(fileLocation(zip.file)).toContain('pack.zip');
    expect(fileLocation(zip.file)).toContain('inside/example.dem');
    expect(fileName(dem.file)).toBe('demo.dem');
  });
  it('deduplicates across archives and loose demos by verified content only', () => {
    expect(distinctMatches([dem, zip, other])).toEqual([dem, other]);
    expect(distinctMatches([zip, other, dem])).toEqual([zip, other]);
  });
  it('discards removed, changed and renamed sources on rescan even if identifiers match', () => {
    const opened = [dem, zip, other];
    expect(retainUnchanged(opened, [{ ...zip.file, cached: true }, other.file])).toEqual([zip, other]);
    for (const patch of [{ size: 1 }, { modified: 2 }, { entry: 'other.dem' }, { path: 'other.zip' }, { id: 'new' }]) {
      expect(retainUnchanged(opened, [{ ...zip.file, ...patch }])).toEqual([]);
    }
  });
});

describe('direct round filters and replay', () => {
  it('uses the same opening and trade rules as the metrics and excludes absent players from player filters', () => {
    const all = describeRounds(summary, '1');
    expect(filterRounds(all, 'all')).toHaveLength(4);
    expect(filterRounds(all, 'trade').map((item) => item.round.number)).toEqual([1]);
    expect(filterRounds(all, 'firstDeath').map((item) => item.round.number)).toEqual([2]);
    expect(filterRounds(all, 'multi').map((item) => item.round.number)).toEqual([1]);
    expect(filterRounds(all, 'opening')).toHaveLength(0);
    expect(filterRounds(describeRounds(summary, '2'), 'opening').map((item) => item.round.number)).toEqual([1, 2]);
  });
  it('seeks two seconds before the selected event, bounded by the round', () => {
    expect(leadIn(start, 300, 64)).toBe(172);
    expect(leadIn(start, 165, 64)).toBe(100);
    expect(leadIn(start, 300, 32)).toBe(236);
    expect(leadIn(start, 999, 64)).toBe(500);
  });
  it('uses only recorded frames at or before playback and blanks gaps', () => {
    const frames: DirectFrame[] = [100, 108, 116, 180].map((tick) => ({ tick, players: [] }));
    expect(recordedFrame([], 100, 64)).toBe(-1);
    expect(recordedFrame(frames, 99, 64)).toBe(-1);
    expect(recordedFrame(frames, 100, 64)).toBe(0);
    expect(recordedFrame(frames, 115, 64)).toBe(1);
    expect(recordedFrame(frames, 116, 64)).toBe(2);
    expect(recordedFrame(frames, 160, 64)).toBe(-1);
    expect(recordedFrame(frames, 180, 64)).toBe(3);
    expect(recordedFrame(frames, 190, 32)).toBe(-1);
  });
});

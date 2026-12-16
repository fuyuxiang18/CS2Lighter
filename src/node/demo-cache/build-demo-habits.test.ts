import { expect, it, vi } from 'vite-plus/test';
import { DemoSource, TeamNumber } from 'csdm/common/types/counter-strike';
import type { DemoCacheMatch } from 'csdm/common/types/demo-data-cache';
import type { PersonalMatchStats } from 'csdm/common/types/personal-stats';
import { buildDemoHabits } from './build-demo-habits';

const read = vi.hoisted(() => vi.fn());
vi.mock('csdm/node/database/database', () => ({ db: {} }));
vi.mock('csdm/node/database/kills/fetch-kills', () => ({ fetchKills: () => Promise.resolve([]) }));
vi.mock('csdm/node/database/player-position/read-position-rows', () => ({
  readHabitPositions: read,
  hasPackedPositions: () => Promise.resolve(true),
}));

it('uses verified participation even when the last round has no economy row and only reads the selected player', async () => {
  const match: DemoCacheMatch = {
    checksum: 'aa',
    date: '2026-01-01',
    analyzeDate: '2026-01-02',
    demoPath: 'a.dem',
    mapName: 'de_cache',
    buildNumber: 1,
    gameMode: 'competitive',
    source: DemoSource.PerfectWorld,
    tickrate: 64,
    singleLevelMap: true,
  };
  const player = {
    steamId: 'one',
    rounds: [
      { roundNumber: 12, side: TeamNumber.T, startTick: 10, roundEndTick: 110 },
      { roundNumber: 13, side: TeamNumber.CT, startTick: 200, roundEndTick: 300, economyType: null, moneySpent: null },
    ],
  } as PersonalMatchStats;
  read.mockResolvedValue(
    [200, 264].map((tick) => ({ roundNumber: 13, tick, side: TeamNumber.CT, isAlive: true, x: 20, y: 32, z: 0 })),
  );
  const habits = await buildDemoHabits(match, undefined, [player]);
  expect(read).toHaveBeenCalledExactlyOnceWith('aa', 'one', [12, 13], undefined);
  expect(habits.one.all).toMatchObject({ roundCount: 2, positionRoundCount: 1, observedSeconds: 1 });
  expect(habits.one.t).toMatchObject({ roundCount: 1, positionRoundCount: 0 });
  expect(habits.one.ct).toMatchObject({ roundCount: 1, positionRoundCount: 1 });
});

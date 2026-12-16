import { createHash } from 'node:crypto';
import type { CompiledQuery, DatabaseConnection, QueryResult } from 'kysely';
import type { Database } from 'csdm/node/database/schema';
import { beforeEach, expect, it, vi } from 'vite-plus/test';
import { DemoSource, Game } from 'csdm/common/types/counter-strike';
import { getDemoCacheDescriptor } from './demo-cache-descriptor';

const mocks = vi.hoisted(() => ({
  rows: new Map<string, unknown[]>(),
  queries: [] as { sql: string; parameters: readonly unknown[] }[],
  check: vi.fn(),
  radar: vi.fn(),
}));
vi.mock('csdm/node/database/matches/match-import-state', () => ({ assertMatchImportComplete: mocks.check }));
vi.mock('csdm/node/filesystem/maps/get-map-lower-radar-file-path', () => ({ getMapLowerRadarFilePath: mocks.radar }));
vi.mock('csdm/node/database/database', async () => {
  const { DummyDriver, Kysely, PostgresAdapter, PostgresIntrospector, PostgresQueryCompiler } = await import('kysely');
  class SyntheticDriver extends DummyDriver {
    override acquireConnection(): Promise<DatabaseConnection> {
      return Promise.resolve({
        executeQuery<R>(query: CompiledQuery): Promise<QueryResult<R>> {
          mocks.queries.push({ sql: query.sql, parameters: query.parameters });
          const table = query.sql.match(/from "([a-z_]+)"/)?.[1] ?? '';
          return Promise.resolve({ rows: (mocks.rows.get(table) ?? []) as R[] });
        },
        async *streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> {
          yield await Promise.resolve({ rows: [] });
        },
      });
    }
  }
  return {
    db: new Kysely<Database>({
      dialect: {
        createDriver: () => new SyntheticDriver(),
        createAdapter: () => new PostgresAdapter(),
        createIntrospector: (database) => new PostgresIntrospector(database),
        createQueryCompiler: () => new PostgresQueryCompiler(),
      },
    }),
  };
});

function row(checksum: string) {
  return {
    checksum,
    demo_path: 'D:/测试/' + checksum + '.dem',
    build_number: 100,
    date: new Date('2026-01-01'),
    analyze_date: new Date('2026-01-02'),
    game_mode_str: 'competitive',
    game: Game.CS2,
    tickrate: 64,
    threshold_z: 0,
    map_name: 'de_mirage',
    source: DemoSource.PerfectWorld,
  };
}
beforeEach(() => {
  mocks.rows.clear();
  mocks.queries.length = 0;
  mocks.check.mockReset().mockResolvedValue(undefined);
  mocks.radar.mockReset().mockResolvedValue(undefined);
});

it('combines duplicate lookups, keeps the schema-3 digest and refreshes metadata on the next request', async () => {
  mocks.rows.set('matches', [row('aa'), row('bb'), { ...row('cc'), threshold_z: null }]);
  const [a, b, secondA, c] = await Promise.all(['aa', 'bb', 'aa', 'cc'].map(getDemoCacheDescriptor));
  expect(mocks.queries).toHaveLength(1);
  expect(mocks.queries[0].parameters).toEqual(['aa', 'bb', 'cc', Game.CS2]);
  expect(mocks.queries[0].sql).toContain('left join "maps"');
  expect(mocks.radar).toHaveBeenCalledTimes(1);
  expect(mocks.check).toHaveBeenCalledTimes(8);
  const legacy = {
    checksum: 'aa',
    demoPath: 'D:/测试/aa.dem',
    date: '2026-01-01T00:00:00.000Z',
    analyzeDate: '2026-01-02T00:00:00.000Z',
    mapName: 'de_mirage',
    buildNumber: 100,
    gameMode: 'competitive',
    source: DemoSource.PerfectWorld,
    tickrate: 64,
    floorThresholdZ: 0,
    singleLevelMap: true,
  };
  expect(a.match).toEqual(legacy);
  expect(a.revision).toBe(
    createHash('sha256')
      .update(JSON.stringify([3, legacy]))
      .digest('hex'),
  );
  expect(secondA).toEqual(a);
  expect(b.match.checksum).toBe('bb');
  expect(c.match.singleLevelMap).toBe(false);
  expect(c.match.floorThresholdZ).toBeUndefined();
  mocks.rows.set('matches', [{ ...row('aa'), threshold_z: 200 }]);
  const changed = await getDemoCacheDescriptor('aa');
  expect(changed.revision).not.toBe(a.revision);
  expect(mocks.queries).toHaveLength(2);
  expect(mocks.radar).toHaveBeenCalledTimes(1);
});

it('keeps failed metadata isolated, rejects an import that started during the query and bounds statement size', async () => {
  const rows = Array.from({ length: 513 }, (_, i) => row(i.toString(16)));
  mocks.rows.set('matches', rows);
  const results = await Promise.allSettled([...rows.map((r) => r.checksum), 'missing'].map(getDemoCacheDescriptor));
  expect(results.filter((item) => item.status === 'fulfilled')).toHaveLength(513);
  expect(results.at(-1)?.status).toBe('rejected');
  expect(mocks.queries).toHaveLength(2);
  expect(mocks.queries[0].parameters).toHaveLength(513);
  expect(mocks.radar).toHaveBeenCalledTimes(1);
  mocks.check.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('import started'));
  await expect(getDemoCacheDescriptor('1')).rejects.toThrow('import started');
});

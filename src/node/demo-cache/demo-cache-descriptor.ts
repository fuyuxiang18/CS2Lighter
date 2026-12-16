import { createHash } from 'node:crypto';
import { db } from 'csdm/node/database/database';
import { Game } from 'csdm/common/types/counter-strike';
import type { DemoCacheMatch } from 'csdm/common/types/demo-data-cache';
import { getMapLowerRadarFilePath } from 'csdm/node/filesystem/maps/get-map-lower-radar-file-path';
import { DEMO_CACHE_SCHEMA_VERSION } from './cache-storage';
import { assertMatchImportComplete } from 'csdm/node/database/matches/match-import-state';

type Descriptor = { match: DemoCacheMatch; revision: string };
type Request = { checksum: string; resolve: (descriptor: Descriptor) => void; reject: (error: unknown) => void };
const pending: Request[] = [];

// Coalesce same-turn dashboard/AI requests. No descriptor persists between turns,
// so a later import or replacement is always checked against fresh DB metadata.
export async function getDemoCacheDescriptor(checksum: string): Promise<Descriptor> {
  await assertMatchImportComplete(checksum);
  const result = await new Promise<Descriptor>((resolve, reject) => {
    pending.push({ checksum, resolve, reject });
    if (pending.length === 1) queueMicrotask(() => void resolveDescriptors(pending.splice(0)));
  });
  await assertMatchImportComplete(checksum);
  return result;
}

async function resolveDescriptors(requests: Request[]) {
  const radars = new Map<string, Promise<string | undefined>>();
  const checksums = [...new Set(requests.map((request) => request.checksum))];
  const waiting = new Map<string, Request[]>();
  for (const request of requests) {
    const group = waiting.get(request.checksum) ?? [];
    group.push(request);
    waiting.set(request.checksum, group);
  }
  for (let index = 0; index < checksums.length; index += 512) {
    const batch = checksums.slice(index, index + 512);
    try {
      const rows = await db
        .selectFrom('matches as m')
        .innerJoin('demos as d', 'd.checksum', 'm.checksum')
        .leftJoin('maps as map', (join) => join.onRef('map.name', '=', 'd.map_name').onRef('map.game', '=', 'd.game'))
        .select([
          'm.checksum',
          'm.demo_path',
          'm.analyze_date',
          'm.game_mode_str',
          'd.date',
          'd.map_name',
          'd.build_number',
          'd.source',
          'd.tickrate',
          'd.game',
          'map.threshold_z',
        ])
        .where('m.checksum', 'in', batch)
        .where('d.game', '=', Game.CS2)
        .execute();
      const byId = new Map(rows.map((row) => [row.checksum, row]));
      await Promise.all(
        batch.map(async (checksum) => {
          const group = waiting.get(checksum)!;
          try {
            const row = byId.get(checksum);
            if (!row) throw new Error('The CS2 match is no longer available');
            let singleLevelMap = false;
            if (row.threshold_z === 0) {
              const radar = radars.get(row.map_name) ?? getMapLowerRadarFilePath(row.map_name, Game.CS2);
              radars.set(row.map_name, radar);
              singleLevelMap = (await radar) === undefined;
            }
            // Property order is part of the source digest used by older schema-3 files.
            const match: DemoCacheMatch = {
              checksum,
              demoPath: row.demo_path,
              date: row.date.toISOString(),
              analyzeDate: row.analyze_date.toISOString(),
              mapName: row.map_name,
              buildNumber: row.build_number,
              gameMode: row.game_mode_str,
              source: row.source,
              tickrate: row.tickrate,
              floorThresholdZ: row.threshold_z ?? undefined,
              singleLevelMap,
            };
            const revision = createHash('sha256')
              .update(JSON.stringify([DEMO_CACHE_SCHEMA_VERSION, match]))
              .digest('hex');
            for (const request of group) request.resolve({ match, revision });
          } catch (error) {
            for (const request of group) request.reject(error);
          }
        }),
      );
    } catch (error) {
      for (const checksum of batch) for (const request of waiting.get(checksum)!) request.reject(error);
    }
  }
}

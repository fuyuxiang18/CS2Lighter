import { DemoSource, Game, TeamNumber } from 'csdm/common/types/counter-strike';
import type { ReviewWorkspace, WorkspaceRequest } from 'csdm/common/types/review-workspace';
import { loadPlayerMetrics } from 'csdm/node/demo-cache/demo-cache-service';
import { db } from 'csdm/node/database/database';
import { getIncompleteMatchImports } from 'csdm/node/database/matches/match-import-state';
import { aggregatePersonalStats } from 'csdm/node/database/personal-stats/aggregate-personal-stats';
import { buildReviewInsights, trainingComparison } from './build-review-insights';
import { buildMatchBrief } from './build-match-brief';

export async function fetchReviewWorkspace(payload: WorkspaceRequest): Promise<ReviewWorkspace> {
  const { steamId, view, side, mapName, source, training, checksum } = payload;
  if (
    typeof steamId !== 'string' ||
    !/^\d{17}$/.test(steamId) ||
    !['home', 'insights', 'stats', 'index'].includes(view) ||
    (checksum !== undefined && (typeof checksum !== 'string' || !/^[a-f0-9]{1,64}$/.test(checksum))) ||
    (side !== undefined && side !== TeamNumber.CT && side !== TeamNumber.T) ||
    (source !== undefined && !Object.values(DemoSource).includes(source)) ||
    (mapName !== undefined && (typeof mapName !== 'string' || !mapName || mapName.length > 128))
  )
    throw new Error('Invalid review selection');
  const incomplete = await getIncompleteMatchImports();
  const rows = await db
    .selectFrom('matches as m')
    .innerJoin('demos as d', 'd.checksum', 'm.checksum')
    .innerJoin('players as p', 'p.match_checksum', 'm.checksum')
    .select([
      'm.checksum',
      'd.map_name as mapName',
      'd.source',
      'd.date',
      'm.game_mode_str as gameMode',
      'd.build_number as buildNumber',
    ])
    .where('d.game', '=', Game.CS2)
    .where('p.steam_id', '=', steamId)
    .distinct()
    .orderBy('d.date', 'desc')
    .orderBy('m.checksum')
    .execute();
  const library = rows.filter((item) => !incomplete.has(item.checksum));
  const response: ReviewWorkspace = {
    maps: [...new Set(library.map((item) => item.mapName))].sort(),
    sources: [...new Set(library.map((item) => item.source))].sort(),
    library:
      view === 'home'
        ? library.map((item) => ({
            checksum: item.checksum,
            mapName: item.mapName,
            date: item.date.toISOString(),
            source: item.source,
          }))
        : [],
    skipped: rows.length - library.length,
  };
  if (view === 'index') return response;
  const target = checksum ? library.find((item) => item.checksum === checksum) : library[0];
  // Home never needs to unpack an entire career to show one game.
  const selected =
    view === 'home'
      ? target
        ? [
            target,
            ...library
              .filter(
                (item) =>
                  target.buildNumber > 0 &&
                  item.buildNumber === target.buildNumber &&
                  item.gameMode === target.gameMode &&
                  item.mapName === target.mapName &&
                  item.source === target.source &&
                  item.date < target.date,
              )
              .slice(0, 10),
          ]
        : []
      : library.filter((item) => (!mapName || mapName === item.mapName) && (!source || source === item.source));
  const keys = new Set(selected.map((item) => item.checksum));
  if (training && view !== 'stats') {
    for (const item of library) {
      if (
        item.gameMode === training.gameMode &&
        item.mapName === training.mapName &&
        item.source === training.source &&
        item.buildNumber === training.buildNumber
      )
        keys.add(item.checksum);
    }
  }
  const facts = await loadPlayerMetrics([...keys], steamId, { allowPartial: true });
  response.skipped += Math.max(0, keys.size - facts.length);
  if (view === 'home') {
    const match = facts.find((item) => item.checksum === target?.checksum);
    if (match) response.brief = buildMatchBrief(match, facts);
    if (training) response.training = trainingComparison(facts, training);
  } else if (view === 'stats') {
    response.stats = aggregatePersonalStats(facts, payload, selected.length);
    response.stats.mapNames = response.maps;
  } else {
    response.insights = buildReviewInsights(facts, payload, selected.length);
  }
  return response;
}

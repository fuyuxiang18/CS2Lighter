import { Game, TeamNumber } from 'csdm/common/types/counter-strike';
import type { ReviewDuelsPayload } from 'csdm/common/types/review-duels';
import { db } from '../database';
import { collectDuels, pageDuels } from './build-review-duels';
import type { ReviewDuel } from 'csdm/common/types/review-duels';
import { getDemoCacheGeneration } from 'csdm/node/demo-cache/cache-generation';
import { getIncompleteMatchImports } from 'csdm/node/database/matches/match-import-state';

import { roundClockColumns, killColumns, damageColumns } from 'csdm/node/database/personal-stats/combat-events';

type Match = { checksum: string; map_name: string; date: Date; tickrate: number; analyze_date: Date };
type Cached = { expires: number; events: ReviewDuel[] };
const recent = new Map<string, Cached>();
let cachedEventCount = 0;

// Keep only the recent encounters, never raw player events, so paging/filtering doesn't rescan every demo.
function forget(key: string) {
  cachedEventCount -= recent.get(key)?.events.length ?? 0;
  recent.delete(key);
}

function remember(key: string, events: ReviewDuel[]) {
  if (events.length > 12000) return;
  forget(key);
  while (recent.size >= 256 || cachedEventCount + events.length > 12000) forget(recent.keys().next().value!);
  recent.set(key, { events, expires: Date.now() + 120000 });
  cachedEventCount += events.length;
}

export async function fetchReviewDuels(payload: ReviewDuelsPayload) {
  if (
    !payload ||
    typeof payload.steamId !== 'string' ||
    !/^\d{17}$/.test(payload.steamId) ||
    (payload.side !== undefined && payload.side !== TeamNumber.T && payload.side !== TeamNumber.CT) ||
    (payload.page !== undefined && (!Number.isSafeInteger(payload.page) || payload.page < 0)) ||
    (payload.filter !== undefined && !['all', 'opening', 'kills', 'deaths', 'damage'].includes(payload.filter))
  )
    throw new Error('Invalid duel filters');
  let query = db
    .selectFrom('demos as d')
    .innerJoin('matches as m', 'm.checksum', 'd.checksum')
    .innerJoin('players as p', 'p.match_checksum', 'd.checksum')
    .select(['d.checksum', 'd.map_name', 'd.date', 'd.tickrate', 'm.analyze_date'])
    .distinct()
    .where('p.steam_id', '=', payload.steamId)
    .where('d.game', '=', Game.CS2);
  if (payload.checksum) query = query.where('d.checksum', '=', payload.checksum);
  if (payload.mapName) query = query.where('d.map_name', '=', payload.mapName);
  if (payload.source) query = query.where('d.source', '=', payload.source);
  const incomplete = await getIncompleteMatchImports();
  const matches = (await query.execute()).filter(
    (match) => match.tickrate > 0 && Number.isFinite(match.tickrate) && !incomplete.has(match.checksum),
  );
  const events: ReviewDuel[] = [];
  const missing: { match: Match; key: string; generation: number }[] = [];
  for (const match of matches) {
    const generation = getDemoCacheGeneration(match.checksum);
    const key = JSON.stringify([
      payload.steamId,
      match.checksum,
      match.map_name,
      match.date,
      match.tickrate,
      match.analyze_date,
      generation,
    ]);
    const hit = recent.get(key);
    if (hit && hit.expires > Date.now()) {
      events.push(...hit.events);
      recent.delete(key);
      recent.set(key, hit);
    } else {
      if (hit) forget(key);
      missing.push({ match, key, generation });
    }
  }
  for (let offset = 0; offset < missing.length; offset += 48) {
    const batch = missing.slice(offset, offset + 48);
    const rows = await readEncounters(
      batch.map(({ match }) => match),
      payload.steamId,
    );
    const groups = new Map<string, ReviewDuel[]>();
    for (const row of rows) {
      const items = groups.get(row.checksum) ?? [];
      items.push(row);
      groups.set(row.checksum, items);
    }
    for (const { match, key, generation } of batch) {
      if (incomplete.has(match.checksum) || getDemoCacheGeneration(match.checksum) !== generation) continue;
      const items = groups.get(match.checksum) ?? [];
      remember(key, items);
      events.push(...items);
    }
  }
  return pageDuels(events, payload);
}

async function readEncounters(matches: Match[], steamId: string) {
  const checksums = matches.map((match) => match.checksum);
  const [kills, damages, rounds, players, participation] = await Promise.all([
    db
      .selectFrom('kills')
      .select([...killColumns, 'match_checksum', 'killer_name', 'victim_name'])
      .where('match_checksum', 'in', checksums)
      .execute(),
    db
      .selectFrom('damages')
      .select([...damageColumns, 'match_checksum', 'id', 'frame'])
      .where('match_checksum', 'in', checksums)
      .where((eb) => eb.or([eb('attacker_steam_id', '=', steamId), eb('victim_steam_id', '=', steamId)]))
      .execute(),
    db
      .selectFrom('rounds')
      .select([...roundClockColumns, 'match_checksum'])
      .where('match_checksum', 'in', checksums)
      .execute(),
    db
      .selectFrom('players')
      .select(['match_checksum', 'steam_id', 'name'])
      .where('match_checksum', 'in', checksums)
      .execute(),
    db
      .selectFrom('player_economies')
      .select(['match_checksum', 'round_number', 'player_side'])
      .where('match_checksum', 'in', checksums)
      .where('player_steam_id', '=', steamId)
      .execute(),
  ]);
  return collectDuels({ matches, kills, damages, rounds, players, participation }, steamId);
}

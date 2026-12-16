import { db } from 'csdm/node/database/database';
import { Game } from 'csdm/common/types/counter-strike';
import type { HabitsIdentityCandidate } from 'csdm/common/types/habits';
import { getIncompleteMatchImports } from 'csdm/node/database/matches/match-import-state';
import { aggregateHabitsIdentities, suggestHabitsIdentities } from './aggregate-habits-identities';

export async function findHabitsIdentity(nickname: string, suggest = false): Promise<HabitsIdentityCandidate[]> {
  if (typeof nickname !== 'string' || (!suggest && nickname.trim().length === 0) || nickname.length > 128) {
    return [];
  }

  // Original demo names only: an account display override must not silently bind an identity.
  const pending = await getIncompleteMatchImports();
  const query = db
    .selectFrom('players as p')
    .innerJoin('demos as d', 'd.checksum', 'p.match_checksum')
    .innerJoin('matches as m', 'm.checksum', 'p.match_checksum')
    .select(['p.steam_id as steamId', 'p.name as nickname', 'd.checksum', 'd.date'])
    .where('d.game', '=', Game.CS2)
    .orderBy('d.date', 'desc')
    .orderBy('d.checksum', 'desc');
  const rows = (await (suggest ? query : query.where('p.name', '=', nickname)).execute()).filter(
    (row) => !pending.has(row.checksum),
  );
  if (suggest) return suggestHabitsIdentities(rows);

  return aggregateHabitsIdentities(nickname, rows);
}

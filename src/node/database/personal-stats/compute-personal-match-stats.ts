import type { PersonalMatchStats } from 'csdm/common/types/personal-stats';
import { db } from 'csdm/node/database/database';
import { buildPersonalMatchStats } from './build-personal-match-stats';

import { roundClockColumns, killColumns, damageColumns } from './combat-events';

export async function computePersonalMatchStats(checksum: string): Promise<PersonalMatchStats[]> {
  const [demo, match, players, rounds, economies, kills, damages, shots, clutches, blinds, plants, defuses] =
    await Promise.all([
      db
        .selectFrom('demos')
        .select(['checksum', 'date', 'map_name', 'source', 'build_number', 'tickrate'])
        .where('checksum', '=', checksum)
        .executeTakeFirstOrThrow(),
      db
        .selectFrom('matches')
        .select(['winner_name', 'game_mode_str', 'max_rounds', 'shot_count'])
        .where('checksum', '=', checksum)
        .executeTakeFirstOrThrow(),
      db
        .selectFrom('players')
        .select(['steam_id', 'name', 'team_name'])
        .where('match_checksum', '=', checksum)
        .execute(),
      db
        .selectFrom('rounds')
        .select([...roundClockColumns, 'team_a_name', 'team_b_name', 'team_a_score', 'team_b_score', 'end_reason'])
        .where('match_checksum', '=', checksum)
        .execute(),
      db
        .selectFrom('player_economies')
        .select(['round_number', 'player_steam_id', 'player_side', 'type', 'equipment_value', 'money_spent'])
        .where('match_checksum', '=', checksum)
        .execute(),
      db
        .selectFrom('kills')
        .select([
          ...killColumns,
          'is_assister_controlling_bot',
          'assister_steam_id',
          'assister_side',
          'is_assisted_flash',
        ])
        .where('match_checksum', '=', checksum)
        .execute(),
      db.selectFrom('damages').select(damageColumns).where('match_checksum', '=', checksum).execute(),
      db
        .selectFrom('shots')
        .select(['round_number', 'player_steam_id', 'player_side', 'tick', 'weapon_name', 'is_player_controlling_bot'])
        .where('match_checksum', '=', checksum)
        .execute(),
      db.selectFrom('clutches').selectAll().where('match_checksum', '=', checksum).execute(),
      db.selectFrom('player_blinds').selectAll().where('match_checksum', '=', checksum).execute(),
      db.selectFrom('bombs_planted').selectAll().where('match_checksum', '=', checksum).execute(),
      db.selectFrom('bombs_defused').selectAll().where('match_checksum', '=', checksum).execute(),
    ]);
  return buildPersonalMatchStats({
    demo,
    match,
    players,
    rounds,
    economies,
    kills,
    damages,
    shots,
    clutches,
    blinds,
    plants,
    defuses,
  });
}

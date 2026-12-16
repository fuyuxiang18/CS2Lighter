import { db } from 'csdm/node/database/database';
import { TeamNumber } from 'csdm/common/types/counter-strike';
import type { DemoCacheMatch, CachedPlayerHabits } from 'csdm/common/types/demo-data-cache';
import type { PersonalMatchStats } from 'csdm/common/types/personal-stats';
import { computePersonalMatchStats } from 'csdm/node/database/personal-stats/compute-personal-match-stats';
import { createHabitsAccumulator, type HabitsPositionSample } from 'csdm/node/database/habits/aggregate-habits';
import { fetchKills } from 'csdm/node/database/kills/fetch-kills';
import { sql } from 'kysely';
import { hasPackedPositions, readHabitPositions } from 'csdm/node/database/player-position/read-position-rows';

export async function buildDemoHabits(
  match: DemoCacheMatch,
  signal?: AbortSignal,
  metrics?: PersonalMatchStats[],
): Promise<Record<string, CachedPlayerHabits>> {
  signal?.throwIfAborted();
  const players = metrics ?? (await computePersonalMatchStats(match.checksum));
  signal?.throwIfAborted();
  const kills = await fetchKills(match.checksum);
  const result: Record<string, CachedPlayerHabits> = {};
  const allRounds = players.flatMap((player) =>
    player.rounds.flatMap((round) =>
      round.roundEndTick === undefined
        ? []
        : [
            {
              playerSteamId: player.steamId,
              number: round.roundNumber,
              freezeEndTick: round.startTick,
              endTick: round.roundEndTick,
              side: round.side,
            },
          ],
    ),
  );
  type Position = HabitsPositionSample & { playerSteamId: string };
  const remaining = new Set(players.map((player) => player.steamId));
  function addPlayer(steamId: string, positions: HabitsPositionSample[]) {
    const rounds = allRounds.filter((round) => round.playerSteamId === steamId);
    const input = { ...match, rounds, positions, kills };
    const all = createHabitsAccumulator(steamId, undefined, [match.mapName]);
    const t = createHabitsAccumulator(steamId, TeamNumber.T, [match.mapName]);
    const ct = createHabitsAccumulator(steamId, TeamNumber.CT, [match.mapName]);
    all.addMatch(input);
    t.addMatch(input);
    ct.addMatch(input);
    result[steamId] = { all: all.summary, t: t.summary, ct: ct.summary };
    remaining.delete(steamId);
  }
  if ((metrics && metrics.length <= 4) || (await hasPackedPositions(match.checksum))) {
    for (const steamId of remaining) {
      const rounds = allRounds.filter((round) => round.playerSteamId === steamId).map((round) => round.number);
      addPlayer(steamId, await readHabitPositions(match.checksum, steamId, rounds, signal));
    }
    return result;
  }
  // One position scan and one sort for the match, instead of a complete scan for every player.
  // A PostgreSQL cursor keeps JS memory bounded to one player's observations plus one fetch block.
  await db.transaction().execute(async (transaction) => {
    await sql`SET TRANSACTION READ ONLY`.execute(transaction);
    await sql`DECLARE habits_positions_cursor NO SCROLL CURSOR FOR
      SELECT DISTINCT ON (player_steam_id, round_number, tick)
        player_steam_id AS "playerSteamId", round_number AS "roundNumber", tick, side,
        is_alive AS "isAlive", x, y, z
      FROM player_positions WHERE match_checksum = ${match.checksum}
      ORDER BY player_steam_id, round_number, tick, id`.execute(transaction);
    let steamId: string | undefined;
    let positions: Position[] = [];
    while (true) {
      signal?.throwIfAborted();
      const { rows } = await sql<Position>`FETCH FORWARD 20000 FROM habits_positions_cursor`.execute(transaction);
      signal?.throwIfAborted();
      if (rows.length === 0) break;
      for (const row of rows) {
        if (steamId !== row.playerSteamId) {
          if (steamId !== undefined && remaining.has(steamId)) addPlayer(steamId, positions);
          steamId = row.playerSteamId;
          positions = [];
        }
        positions.push(row);
      }
    }
    if (steamId !== undefined && remaining.has(steamId)) addPlayer(steamId, positions);
    await sql`CLOSE habits_positions_cursor`.execute(transaction);
  });
  for (const steamId of remaining) addPlayer(steamId, []);
  return result;
}

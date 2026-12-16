import type { Insertable } from 'kysely';
import type { PositionBlockTable } from './position-block-table';
import { db } from 'csdm/node/database/database';
import { streamPositionBlocks } from './stream-position-blocks';

/** Stream directly into bounded blocks; an invalid CSV rolls back all player tracks. */
export async function insertPositionBlocks(csvFilePath: string) {
  await db.transaction().execute(async (transaction) => {
    // Avoid one SQL round trip per ~1,000 observations. Keep a hard cap on
    // pending blocks and flush before adding a block that would exceed 1 MiB.
    const batch: Omit<Insertable<PositionBlockTable>, 'id'>[] = [];
    let bytes = 0;
    async function flush() {
      if (!batch.length) return;
      await transaction.insertInto('player_position_blocks').values(batch).execute();
      batch.length = 0;
      bytes = 0;
    }
    await streamPositionBlocks(csvFilePath, async (block) => {
      if (bytes + block.payload.length > 1024 * 1024) await flush();
      batch.push(block);
      bytes += block.payload.length;
      if (batch.length >= 32) await flush();
    });
    await flush();
  });
}

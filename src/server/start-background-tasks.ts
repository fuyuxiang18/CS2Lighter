import { readdir } from 'node:fs/promises';
import { Game } from 'csdm/common/types/counter-strike';
import { db } from 'csdm/node/database/database';
import { getDemoCacheDirectory } from 'csdm/node/demo-cache/cache-directory';
import { loadDemoCaches } from 'csdm/node/demo-cache/demo-cache-service';
import { importProgress } from './import-progress';
import { startAutoImportDemoFolders, stopAutoImportDemoFolders } from './tasks/auto-import-demo-folders';

let started = false;
let generation = 0;

export async function startBackgroundTasks() {
  if (started) return;
  started = true;
  const currentGeneration = generation;
  // Do not materialize an entire career before showing the latest match. Existing
  // files are validated and upgraded when the selected match or view actually needs them.
  importProgress.beginDiscovery();
  try {
    const directory = await getDemoCacheDirectory();
    importProgress.setCacheDirectory(directory);
    const saved = new Set(
      (await readdir(directory.path, { withFileTypes: true })).filter((item) => item.isFile()).map((item) => item.name),
    );
    const matches = await db
      .selectFrom('matches as m')
      .innerJoin('demos as d', 'd.checksum', 'm.checksum')
      .select('m.checksum')
      .where('d.game', '=', Game.CS2)
      .orderBy('d.date', 'desc')
      .execute();
    const missing = matches.map((match) => match.checksum).filter((checksum) => !saved.has(checksum + '.json'));
    await loadDemoCaches(missing, undefined, { discardResults: true, missingAtStartup: true });
  } catch (error) {
    logger.error('Unable to prepare local demo data cache');
    logger.error(error);
  } finally {
    if (currentGeneration === generation) startAutoImportDemoFolders();
    importProgress.finishDiscovery();
  }
}

export function stopBackgroundTasks() {
  started = false;
  generation += 1;
  stopAutoImportDemoFolders();
}

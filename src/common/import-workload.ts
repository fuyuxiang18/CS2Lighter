import type { ImportProgress } from './types/import-progress';

/** A folder snapshot includes known files, duplicate copies and cancelled jobs. Only actual work belongs in the bar. */
export function getImportWorkload(progress: ImportProgress) {
  const total = Math.max(0, progress.total - progress.skipped);
  const settled = progress.completed + progress.failed;
  const percent = total === 0 ? 0 : Math.min(progress.isBlocking ? 99 : 100, Math.floor((settled / total) * 100));
  return { total, settled, percent };
}

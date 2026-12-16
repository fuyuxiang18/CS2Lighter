import type {
  DirectFile,
  DirectFrame,
  DirectResult,
  DirectRound,
  DirectSummary,
} from 'csdm/common/types/direct-review';
import { getDirectRoundStats } from 'csdm/common/direct-review/stats';

export type OpenFile = { file: DirectFile; result: DirectResult };

// A shell launch must select an already authorized source, never add a parent folder.
export function matchExternalDemo(files: DirectFile[], path: string) {
  const normalized = path.replaceAll('\\', '/').toLowerCase();
  return files.find((file) => !file.entry && file.path.replaceAll('\\', '/').toLowerCase() === normalized);
}

export function fileName(file: DirectFile) {
  return (file.entry ?? file.path).split(/[\\/]/).at(-1) ?? file.path;
}

export function fileLocation(file: DirectFile) {
  return file.entry ? `${file.path} → ${file.entry}` : file.path;
}

export function retainUnchanged(opened: OpenFile[], files: DirectFile[]) {
  const byId = new Map(files.map((file) => [file.id, file]));
  return opened.filter(({ file }) => {
    const current = byId.get(file.id);
    return (
      current &&
      current.modified === file.modified &&
      current.size === file.size &&
      current.path === file.path &&
      current.entry === file.entry
    );
  });
}

export function distinctMatches(opened: OpenFile[]) {
  const seen = new Set<string>();
  return opened.filter(({ result }) => {
    if (seen.has(result.contentId)) return false;
    seen.add(result.contentId);
    return true;
  });
}

export function describeRounds(summary: DirectSummary, playerId: string) {
  return summary.rounds.map((round) => ({ round, stats: getDirectRoundStats(round, playerId, summary.tickRate) }));
}

export type RoundDescription = ReturnType<typeof describeRounds>[number];
export type Focus = 'all' | 'opening' | 'firstDeath' | 'trade' | 'multi';

export function filterRounds(rounds: RoundDescription[], focus: Focus) {
  return rounds.filter(({ stats }) => {
    if (focus === 'all') return true;
    if (!stats) return false;
    switch (focus) {
      case 'opening':
        return stats.openingKills > 0;
      case 'firstDeath':
        return stats.openingDeaths > 0;
      case 'trade':
        return stats.tradeKills > 0;
      case 'multi':
        return stats.kills >= 2;
    }
  });
}

// A click on a kill starts just before it. Never extrapolate the last sample across a gap.
export function leadIn(round: DirectRound, tick: number, tickRate: number) {
  return Math.max(round.startTick, Math.min(round.endTick, tick - Math.round(tickRate * 2)));
}

export function recordedFrame(frames: DirectFrame[], tick: number, tickRate: number) {
  let low = 0;
  let high = frames.length - 1;
  while (low <= high) {
    const middle = (low + high) >>> 1;
    if (frames[middle].tick <= tick) low = middle + 1;
    else high = middle - 1;
  }
  const frame = frames[high];
  return frame && tick - frame.tick <= Math.max(1, 0.25 * tickRate) ? high : -1;
}

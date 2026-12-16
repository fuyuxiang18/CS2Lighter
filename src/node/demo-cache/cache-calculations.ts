import type { DemoDataCache } from 'csdm/common/types/demo-data-cache';
import type { PersonalMatchStats } from 'csdm/common/types/personal-stats';
import { TeamNumber } from 'csdm/common/types/counter-strike';

// Keep the legacy schema-3 calculations at revision 1. Increment only the affected
// calculation when its inputs/formula change; neither revision depends on appVersion.
export const CACHE_CALCULATIONS = { habits: 2, metrics: 4 } as const;

// The first spatial calculation only counted players with economy snapshots.
// Recheck it once using verified participation, without rescanning unaffected tracks.
export function spatialUpgradePlayers(saved: DemoDataCache, metrics: PersonalMatchStats[]) {
  return metrics.filter(({ steamId, rounds }) => {
    const old = saved.habitsBySteamId[steamId];
    if (!old) return rounds.length > 0;
    const ct = rounds.filter((round) => round.side === TeamNumber.CT).length;
    return old.all.roundCount !== rounds.length || old.ct.roundCount !== ct || old.t.roundCount !== rounds.length - ct;
  });
}

export function planCacheCalculations(saved: DemoDataCache | undefined, sourceRevision: string) {
  const sameSource = saved?.revision === sourceRevision;
  const revisions = saved?.calculations ?? { habits: 1, metrics: 1 };
  return {
    habits: !sameSource || revisions.habits !== CACHE_CALCULATIONS.habits,
    metrics: !sameSource || revisions.metrics !== CACHE_CALCULATIONS.metrics,
  };
}

export function isDemoCacheCurrent(saved: DemoDataCache | undefined, sourceRevision: string) {
  const plan = planCacheCalculations(saved, sourceRevision);
  return !plan.habits && !plan.metrics;
}

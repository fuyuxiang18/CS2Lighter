import type { ReviewBattleRequest } from 'csdm/common/types/review-batch';
import type { RoundScene, RoundPick, RoundMoment } from 'csdm/common/types/review-workspace';
import type { ReviewPreview } from 'csdm/common/types/review-preview';

// A lesson belongs to one particular event. Another moment of the same round
// must never inherit its training goal, comparison clip or suggested correction.
export function selectReviewMoment(
  round: RoundPick,
  tick: number,
  topic: string | null,
  kind: string | null = null,
): RoundPick {
  const byTopic: Record<string, RoundMoment['kind'][]> = {
    'lost-clutches': ['clutch'],
    'team-flashes': ['team-flash', 'enemy-flash', 'throw'],
    'untraded-deaths': ['opening-death', 'death'],
    'opening-deaths': ['opening-death', 'opening-kill'],
    'opening-advantage-lost': ['opening-kill'],
  };
  const requested = round.moments.find(
    (m) => m.tick === tick && (tick > 0 || kind !== null) && (!kind || m.kind === kind),
  );
  const choices = topic && Object.hasOwn(byTopic, topic) ? byTopic[topic] : [];
  const anchor = requested ?? choices.map((type) => round.moments.find((m) => m.kind === type)).find(Boolean);
  if (!anchor || (anchor.tick === round.anchor.tick && anchor.kind === round.anchor.kind)) return round;
  return { ...round, anchor, lesson: null };
}

export function sceneWindow(scene: RoundScene) {
  const { checksum, roundNumber, startTick, tickrate, anchor } = scene;
  if (
    !Number.isFinite(tickrate) ||
    tickrate <= 0 ||
    tickrate > 256 ||
    !Number.isSafeInteger(anchor.tick) ||
    !Number.isSafeInteger(startTick) ||
    startTick < 0 ||
    anchor.tick < startTick
  )
    return null;
  return {
    checksum,
    roundNumber,
    startTick: Math.max(startTick, anchor.tick - Math.round(tickrate * 7)),
    endTick: anchor.tick + Math.round(tickrate * (anchor.kind === 'start' ? 15 : 4)),
  };
}

export function sharedInterval(entries: { anchor: number; preview: ReviewPreview }[]) {
  if (entries.length === 0) return null;
  let start = -Infinity,
    end = Infinity;
  for (const { anchor, preview } of entries) {
    const { tickrate, startTick, endTick } = preview;
    if (
      !Number.isFinite(tickrate) ||
      tickrate <= 0 ||
      anchor < startTick ||
      anchor > endTick ||
      !preview.positions.length
    )
      return null;
    start = Math.max(start, (startTick - anchor) / tickrate);
    end = Math.min(end, (endTick - anchor) / tickrate);
  }
  return end > start ? { start, end } : null;
}

export function sceneRecording(scene: RoundScene): ReviewBattleRequest | null {
  const bounds = sceneWindow(scene);
  if (!bounds) return null;
  const { kind, tick } = scene.anchor;
  const combat = ['kill', 'trade', 'opening-kill', 'opening-death', 'death'].includes(kind);
  // A utility, plant, defuse or clutch marker doesn't identify an opponent.
  return { ...bounds, steamId: scene.steamId, ...(combat ? { eventTick: tick } : { includeOpponent: false }) };
}

import { TeamNumber } from 'csdm/common/types/counter-strike';
import type { ReviewPreviewPosition } from 'csdm/common/types/review-preview';

export function buildReviewPreviewFrames(positions: ReviewPreviewPosition[]) {
  const byTick = new Map<number, ReviewPreviewPosition[]>();
  for (const position of positions) {
    const frame = byTick.get(position.tick) ?? [];
    frame.push(position);
    byTick.set(position.tick, frame);
  }
  return [...byTick].sort(([a], [b]) => a - b).map(([tick, players]) => ({ tick, players }));
}

// Render the latest recorded frame, never a future frame or a position across a long gap.
export function reviewPreviewFrameAt(
  frames: ReturnType<typeof buildReviewPreviewFrames>,
  tick: number,
  tickrate: number,
) {
  let low = 0;
  let high = frames.length - 1;
  while (low <= high) {
    const middle = (low + high) >>> 1;
    if (frames[middle].tick <= tick) low = middle + 1;
    else high = middle - 1;
  }
  const frame = frames[high];
  return frame && tick - frame.tick <= Math.max(1, tickrate * 0.2) ? frame : undefined;
}

// Compare the last observed snapshot before contact, not a death position or a projected route.
export function describeSpacing(
  frames: ReturnType<typeof buildReviewPreviewFrames>,
  anchor: number,
  rate: number,
  steamId: string,
) {
  if (!Number.isFinite(rate) || rate <= 0) return null;
  const target = anchor - rate;
  const frame = reviewPreviewFrameAt(frames, target, rate);
  if (!frame || target - frame.tick > rate * 0.05 || !Number.isSafeInteger(anchor)) return null;
  const own = frame.players.find((p) => p.playerSteamId === steamId);
  if (
    !own?.isAlive ||
    !Number.isFinite(own.health + own.x + own.y + own.z) ||
    own.health <= 0 ||
    (own.side !== TeamNumber.T && own.side !== TeamNumber.CT)
  )
    return null;
  const distances = frame.players
    .filter(
      (p) =>
        p.playerSteamId !== steamId &&
        p.side === own.side &&
        p.isAlive &&
        p.health > 0 &&
        Number.isFinite(p.x + p.y + p.z),
    )
    .map((p) => Math.hypot(p.x - own.x, p.y - own.y, p.z - own.z) * 0.0254);
  return { health: own.health, meters: distances.length ? Math.min(...distances) : null };
}

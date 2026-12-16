import { describe, expect, it } from 'vite-plus/test';
import { TeamNumber } from 'csdm/common/types/counter-strike';
import { buildReviewPreviewFrames, describeSpacing, reviewPreviewFrameAt } from './review-preview-frames';
import type { ReviewPreviewPosition } from 'csdm/common/types/review-preview';

describe('review preview frames', () => {
  it('groups exact recorded ticks and does not borrow future or stale positions', () => {
    const positions = [{ tick: 104 }, { tick: 100 }, { tick: 100 }, { tick: 200 }] as ReviewPreviewPosition[];
    const frames = buildReviewPreviewFrames(positions);
    expect(frames.map((frame) => frame.tick)).toEqual([100, 104, 200]);
    expect(reviewPreviewFrameAt(frames, 99, 64)).toBeUndefined();
    expect(reviewPreviewFrameAt(frames, 101, 64)?.players).toHaveLength(2);
    expect(reviewPreviewFrameAt(frames, 104, 64)?.tick).toBe(104);
    expect(reviewPreviewFrameAt(frames, 150, 64)).toBeUndefined();
    expect(reviewPreviewFrameAt([], 100, 64)).toBeUndefined();
  });
});

function player(playerSteamId: string, changes: Partial<ReviewPreviewPosition> = {}): ReviewPreviewPosition {
  return {
    playerSteamId,
    playerName: playerSteamId,
    side: TeamNumber.T,
    isAlive: true,
    health: 87,
    tick: 960,
    x: 10,
    y: 20,
    z: 30,
    yaw: 0,
    ...changes,
  };
}

describe('spacing one second before the event', () => {
  it('uses the nearest living ally in three dimensions and the health from that snapshot', () => {
    const frames = buildReviewPreviewFrames([
      player('self'),
      player('dead', { isAlive: false }),
      player('empty', { health: 0 }),
      player('opponent', { side: TeamNumber.CT }),
      player('invalid', { x: NaN }),
      player('other-floor', { z: 330 }),
      player('nearest', { x: 40, y: 60, z: 150 }),
      player('self', { tick: 1024, isAlive: false, health: 0 }),
    ]);
    const observed = describeSpacing(frames, 1024, 64, 'self');
    expect(observed?.health).toBe(87);
    expect(observed?.meters).toBeCloseTo(130 * 0.0254);
  });

  it('retains health without inventing a distance when no ally is observed', () => {
    const frames = buildReviewPreviewFrames([player('self'), player('opponent', { side: TeamNumber.CT })]);
    expect(describeSpacing(frames, 1024, 64, 'self')).toEqual({ health: 87, meters: null });
  });

  it('rejects future or over 50 ms old samples even inside the radar hold interval', () => {
    for (const rate of [64, 128]) {
      const target = 1024 - rate;
      const tolerance = Math.floor(rate * 0.05);
      const read = (tick: number) =>
        describeSpacing(buildReviewPreviewFrames([player('self', { tick })]), 1024, rate, 'self');
      expect(read(target - tolerance)?.health).toBe(87);
      expect(read(target - tolerance - 1)).toBeNull();
      expect(read(target + 1)).toBeNull();
    }
  });

  it('suppresses the observation for a missing, dead or invalid player', () => {
    for (const position of [
      player('other'),
      player('self', { health: 0 }),
      player('self', { isAlive: false }),
      player('self', { z: NaN }),
    ]) {
      expect(describeSpacing(buildReviewPreviewFrames([position]), 1024, 64, 'self')).toBeNull();
    }
  });
});

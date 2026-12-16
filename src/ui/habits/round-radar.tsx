import React from 'react';
import { Trans, useLingui } from '@lingui/react/macro';
import { Game, TeamNumber } from 'csdm/common/types/counter-strike';
import { useMaps } from 'csdm/ui/maps/use-maps';
import { useGetMapRadarSrc } from 'csdm/ui/maps/use-get-map-radar-src';
import { RadarLevel } from 'csdm/ui/maps/radar-level';
import { getScaledCoordinateX } from 'csdm/ui/maps/get-scaled-coordinate-x';
import { getScaledCoordinateY } from 'csdm/ui/maps/get-scaled-coordinate-y';
import { reviewPreviewFrameAt, type buildReviewPreviewFrames } from './review-preview-frames';

type Props = {
  frames: ReturnType<typeof buildReviewPreviewFrames>;
  tick: number;
  tickrate: number;
  steamId: string;
  mapName: string;
  level?: RadarLevel | 'auto';
};
export function RoundRadar({ frames, tick, tickrate, steamId, mapName, level = 'auto' }: Props) {
  const { t } = useLingui();
  const maps = useMaps();
  const radar = useGetMapRadarSrc();
  const map = maps.find((m) => m.name === mapName && m.game === Game.CS2);
  const frame = reviewPreviewFrameAt(frames, tick, tickrate);
  const focal = frame?.players.find((p) => p.playerSteamId === steamId);
  if (!map)
    return (
      <p className="p-16">
        <Trans>Radar unavailable for this map.</Trans>
      </p>
    );
  const floor = (z: number) => (map.lowerRadarFilePath && z < map.thresholdZ ? RadarLevel.Lower : RadarLevel.Upper);
  const lastAlive = focal?.isAlive
    ? focal
    : frames
        .findLast(
          (f) =>
            f.tick <= tick &&
            tick - f.tick <= 5 * tickrate &&
            f.players.some((p) => p.playerSteamId === steamId && p.isAlive),
        )
        ?.players.find((p) => p.playerSteamId === steamId);
  const visible = level === 'auto' ? floor(lastAlive?.z ?? focal?.z ?? Infinity) : level;
  const src = radar(mapName, Game.CS2, visible);
  const size = map.radarSize;
  const x = (value: number) => getScaledCoordinateX(map, size, value);
  const y = (value: number) => getScaledCoordinateY(map, size, value);
  const trail: string[] = [];
  if (focal?.isAlive) {
    for (let n = 0; n <= 24; n++) {
      const pos = reviewPreviewFrameAt(frames, tick - (n * tickrate) / 10, tickrate)?.players.find(
        (p) => p.playerSteamId === steamId,
      );
      if (!pos?.isAlive || floor(pos.z) !== visible || !Number.isFinite(pos.x + pos.y)) break;
      trail.push(`${x(pos.x)},${y(pos.y)}`);
    }
  }
  return (
    <div data-review="review-radar" className="relative aspect-square w-full overflow-hidden rounded-8">
      <svg
        viewBox={`0 0 ${size} ${size}`}
        className="size-full"
        role="img"
        aria-label={t`Recorded player positions and facing directions`}
      >
        <image href={src} width={size} height={size} />
        <polyline
          points={trail.join(' ')}
          stroke="var(--radar-self)"
          fill="none"
          strokeWidth={6}
          opacity={0.8}
          strokeLinecap="round"
        />
        {frame &&
          focal &&
          !focal.isAlive &&
          lastAlive &&
          floor(lastAlive.z) === visible &&
          Number.isFinite(lastAlive.x + lastAlive.y) && (
            <path
              d="M-10 -10 10 10M10 -10 -10 10"
              transform={`translate(${x(lastAlive.x)} ${y(lastAlive.y)})`}
              stroke="var(--radar-self)"
              strokeWidth={7}
              strokeLinecap="round"
            >
              <title>{t`Last living position`}</title>
            </path>
          )}
        {frame?.players
          .filter((p) => p.isAlive && floor(p.z) === visible && Number.isFinite(p.x + p.y))
          .toSorted((a, b) => Number(a.playerSteamId === steamId) - Number(b.playerSteamId === steamId))
          .map((p, index) => {
            const own = p.playerSteamId === steamId;
            return (
              <g
                key={`${index}-${p.playerSteamId}`}
                transform={`translate(${x(p.x)} ${y(p.y)})`}
                fill={own ? 'var(--radar-self)' : p.side === TeamNumber.CT ? 'var(--radar-ct)' : 'var(--radar-t)'}
              >
                {Number.isFinite(p.yaw) && (
                  <path
                    transform={`rotate(${-p.yaw})`}
                    d="M6 -10 36 0 6 10Z"
                    stroke="var(--radar-bg)"
                    strokeWidth={2}
                  />
                )}
                {own && <circle r={22} fill="none" stroke="white" strokeWidth={3} />}
                <circle r={own ? 15 : 11} stroke="var(--radar-bg)" strokeWidth={3} />
                <title>
                  {own ? t`You` : p.playerName} · {p.health} HP
                </title>
              </g>
            );
          })}
      </svg>
      {!frame && (
        <div className="absolute inset-0 grid place-items-center bg-overlay text-body text-white">
          <Trans>No position at this instant</Trans>
        </div>
      )}
    </div>
  );
}

import React, { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Trans, useLingui } from '@lingui/react/macro';
import type { DirectReplay, DirectSummary } from 'csdm/common/types/direct-review';
import { Game } from 'csdm/common/types/counter-strike';
import { getDefaultMaps } from 'csdm/node/database/maps/default-maps';
import { ReviewButton } from 'csdm/ui/habits/review-button';
import { HeadshotIcon } from 'csdm/ui/icons/headshot-icon';
import { PlayIcon } from 'csdm/ui/icons/play-icon';
import { PauseIcon } from 'csdm/ui/icons/pause-icon';
import { leadIn, recordedFrame, type RoundDescription } from './direct-session';

type Props = {
  summary: DirectSummary;
  description: RoundDescription;
  id: string;
  playerId: string;
  busy: boolean;
  loadRound: (id: string, number: number) => Promise<DirectReplay | undefined>;
};

function clock(seconds: number) {
  const elapsed = Math.floor(Math.max(0, seconds));
  return `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, '0')}`;
}

type MapImage = { upper: string; lower?: string; size: number };

function Radar({
  summary,
  description,
  playerId,
  frames,
  tick,
}: Pick<Props, 'summary' | 'description' | 'playerId'> & DirectReplay & { tick: number }) {
  const { t } = useLingui();
  const { mapName, tickRate } = summary;
  const [image, setImage] = useState<MapImage | null>();
  const [layer, setLayer] = useState('auto');
  const map = getDefaultMaps(Game.CS2).find((item) => item.name === mapName);
  const known = !!map;
  useEffect(() => {
    if (!known) return;
    let live = true;
    async function load() {
      const [upper, lower] = await Promise.all([
        window.csdm.getMapRadarBase64(mapName, Game.CS2),
        window.csdm.getMapLowerRadarBase64(mapName, Game.CS2),
      ]);
      if (!upper) throw new Error('missing-radar');
      const original = new Image();
      original.src = upper;
      await original.decode();
      if (live) setImage({ upper, lower, size: original.naturalWidth });
    }
    void load().catch(() => {
      if (live) setImage(null);
    });
    return () => {
      live = false;
    };
  }, [mapName, known]);
  if (!map || image === null)
    return (
      <p className="p-16">
        <Trans>Radar unavailable for this map.</Trans>
      </p>
    );
  if (!image)
    return (
      <p className="p-16">
        <Trans>Loading…</Trans>
      </p>
    );
  const { size, upper, lower } = image;
  const frameIndex = recordedFrame(frames, tick, tickRate);
  const frame = frames[frameIndex];
  const focal = frame?.players.find((p) => p.id === playerId);
  const floor = (z: number) => (lower && z < map.threshold_z ? 'lower' : 'upper');
  // Keep the last observed floor after death without projecting an extra player marker.
  const observed =
    focal ??
    (lower && frame
      ? frames
          .findLast((item) => item.tick <= tick && item.players.some((player) => player.id === playerId))
          ?.players.find((player) => player.id === playerId)
      : undefined);
  const level = layer === 'auto' ? floor(observed?.z ?? Infinity) : layer;
  const x = (v: number) => (v - map.position_x) / map.scale;
  const y = (v: number) => (map.position_y - v) / map.scale;
  const scale = size / 1024;
  const sides = new Map(description.round.players.map((p) => [p.id, p.side]));
  const trail: string[] = [];
  for (let i = frameIndex; i >= 0 && tick - frames[i].tick <= tickRate * 2; i--) {
    const pos = frames[i].players.find((p) => p.id === playerId);
    if (!pos || floor(pos.z) !== level || (i < frameIndex && frames[i + 1].tick - frames[i].tick > tickRate * 0.25))
      break;
    trail.push(`${x(pos.x)},${y(pos.y)}`);
  }
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-8 text-caption text-gray-700">
        <div data-review="radar-key" className="flex items-center gap-12">
          <span>
            <Trans>You</Trans>
          </span>
          <span>CT</span>
          <span>T</span>
        </div>
        {focal && <strong className="text-accent tabular-nums">{focal.hp} HP</strong>}
        {lower && (
          <select
            aria-label={t`Radar level`}
            className="appearance-none rounded-4 border border-gray-300 bg-gray-100 px-8 py-4"
            value={layer}
            onChange={(e) => setLayer(e.target.value)}
          >
            <option value="auto">
              <Trans>Auto</Trans>
            </option>
            <option value="upper">
              <Trans>Upper level</Trans>
            </option>
            <option value="lower">
              <Trans>Lower level</Trans>
            </option>
          </select>
        )}
      </div>
      <div data-review="solo-radar">
        <div data-review="review-radar" className="relative aspect-square w-full overflow-hidden rounded-8">
          <svg
            viewBox={`0 0 ${size} ${size}`}
            role="img"
            aria-label={t`Recorded player positions and facing directions`}
            className="size-full"
          >
            <image href={level === 'lower' ? lower : upper} width={size} height={size} />
            <polyline
              points={trail.join(' ')}
              stroke="var(--radar-self)"
              strokeLinecap="round"
              fill="none"
              strokeWidth={6 * scale}
            />
            {frame?.players
              .filter(
                (player) =>
                  player.hp > 0 && floor(player.z) === level && Number.isFinite(player.x + player.y + player.z),
              )
              .toSorted((a, b) => Number(a.id === playerId) - Number(b.id === playerId))
              .map((player) => {
                const self = player.id === playerId;
                const side = sides.get(player.id);
                const name = summary.players.find((p) => p.id === player.id)?.name ?? player.id;
                return (
                  <g
                    key={player.id}
                    transform={`translate(${x(player.x)} ${y(player.y)}) scale(${scale})`}
                    fill={
                      self
                        ? 'var(--radar-self)'
                        : side === 'CT'
                          ? 'var(--radar-ct)'
                          : side === 'T'
                            ? 'var(--radar-t)'
                            : 'white'
                    }
                  >
                    <title>
                      {name} · {player.hp} HP
                    </title>
                    {Number.isFinite(player.yaw) && (
                      <path
                        transform={`rotate(${-player.yaw})`}
                        d="M8 -12 39 0 8 12Z"
                        stroke="var(--radar-bg)"
                        strokeWidth={2}
                      />
                    )}
                    <circle r={self ? 16 : 12} stroke="var(--radar-bg)" strokeWidth={3} />
                    {self && <circle r={22} fill="none" stroke="white" strokeWidth={3} />}
                  </g>
                );
              })}
          </svg>
          {!frame && (
            <div className="absolute inset-0 grid place-items-center bg-overlay text-white">
              <Trans>No position at this instant</Trans>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

export function RoundViewer({ id, summary, description, playerId, busy, loadRound }: Props) {
  const { t } = useLingui();
  const { round, stats } = description;
  const { tickRate } = summary;
  const { startTick, endTick } = round;
  const [data, setData] = useState<DirectReplay>();
  const [tick, setTick] = useState(startTick);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [selected, setSelected] = useState(-1);
  const [seek, setSeek] = useState(0);
  const controls = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (seek) controls.current?.scrollIntoView({ block: 'nearest' });
  }, [seek]);
  const names = new Map(summary.players.map((p) => [p.id, p.name || p.id]));
  const playable = endTick > startTick && tickRate > 0;
  const available = !!data?.frames.length;
  const events = round.kills.toSorted((a, b) => a.tick - b.tick);
  const seconds = (n: number) => clock((n - startTick) / tickRate);
  const readTick = useEffectEvent(() => tick);
  useEffect(() => {
    if (!playing || busy) return;
    const start = performance.now();
    const from = readTick();
    const timer = window.setInterval(
      () => {
        const elapsed = ((performance.now() - start) * speed) / 1000;
        const next = Math.min(endTick, from + Math.floor(elapsed * tickRate));
        setTick(next);
        if (next >= endTick) setPlaying(false);
      },
      Math.min(100, 100 / speed),
    );
    return () => window.clearInterval(timer);
  }, [busy, playing, tickRate, endTick, speed, seek]);

  async function start(index: number) {
    if (!playable || busy) return;
    const startAt = index < 0 ? startTick : leadIn(round, events[index].tick, tickRate);
    if (!available) {
      const result = await loadRound(id, round.number);
      if (!result) return;
      setData(result);
      if (!result.frames.length) return;
    }
    setSeek((sequence) => sequence + 1);
    setSelected(index);
    setTick(startAt);
    setPlaying(true);
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-12">
        <h3 className="text-subtitle font-semibold">R{round.number}</h3>
        {stats && (
          <>
            <strong className={stats.side === 'CT' ? 'text-blue-600' : 'text-orange-600'}>{stats.side}</strong>
            {stats.won !== null && (
              <strong className={stats.won ? 'text-accent' : 'text-red-600'}>{stats.won ? t`Win` : t`Loss`}</strong>
            )}
            <span className="text-body-strong tabular-nums">
              {stats.kills} / {stats.deaths} / {stats.assists}
            </span>
            <span className="text-gray-700">
              <Trans>Damage</Trans> {stats.damage}
            </span>
          </>
        )}
        {playable && <span className="ml-auto text-caption text-gray-700 tabular-nums">{seconds(endTick)}</span>}
      </div>
      <div ref={controls} className="grid min-w-0 grid-cols-2 items-start gap-16">
        <div className="flex min-w-0 flex-col gap-8">
          {available && data ? (
            <>
              <Radar summary={summary} description={description} playerId={playerId} tick={tick} {...data} />
              <input
                className="w-full cursor-pointer accent-accent"
                aria-label={t`Replay timeline`}
                type="range"
                min={startTick}
                max={endTick}
                value={tick}
                onChange={(e) => {
                  setPlaying(false);
                  setSelected(-1);
                  setTick(Number(e.target.value));
                }}
              />
              <div className="flex flex-wrap items-center justify-between gap-8">
                <button
                  type="button"
                  aria-label={playing ? t`Pause` : t`Play`}
                  onClick={() => {
                    if (tick === endTick) setTick(startTick);
                    setPlaying(!playing);
                  }}
                  className="grid size-32 shrink-0 place-items-center rounded-full bg-accent text-on-accent"
                >
                  {playing ? <PauseIcon className="size-16" /> : <PlayIcon className="size-12" />}
                </button>
                <span className="text-caption tabular-nums">
                  {seconds(tick)} / {seconds(endTick)}
                </span>
                <select
                  aria-label={t`Playback speed`}
                  value={speed}
                  onChange={(e) => setSpeed(Number(e.target.value))}
                  className="appearance-none rounded-4 border border-gray-300 bg-gray-100 px-8 py-4 text-caption"
                >
                  {[0.5, 1, 2, 4].map((value) => (
                    <option key={value} value={value}>
                      {value}×
                    </option>
                  ))}
                </select>
              </div>
            </>
          ) : (
            <div
              data-review="review-radar"
              className="flex flex-col items-center justify-center gap-12 rounded-8 p-24 text-center text-white"
            >
              <ReviewButton primary={true} disabled={busy || !playable} onClick={() => void start(-1)}>
                <span className="flex items-center gap-8">
                  <PlayIcon className="size-12" />
                  <Trans>Play this round</Trans>
                </span>
              </ReviewButton>
              <p className="text-caption">
                {!playable || data
                  ? t`No positions for this round.`
                  : t`Positions are read on demand and kept in memory.`}
              </p>
            </div>
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          <h4 className="mb-4 text-body-strong">
            <Trans>Eliminations</Trans> · {events.length}
          </h4>
          {events.map((kill, index) => {
            const self = kill.killer === playerId || kill.victim === playerId;
            return (
              <button
                type="button"
                key={index}
                disabled={busy || !playable || kill.tick < startTick || kill.tick > endTick}
                title={t`Play from two seconds before this event`}
                onClick={() => void start(index)}
                data-review="scene-tab"
                aria-pressed={index === selected}
                className="flex min-w-0 items-center gap-8 rounded-8 border p-8 text-left text-caption disabled:opacity-50"
              >
                <span className="shrink-0 tabular-nums">{playable ? seconds(kill.tick) : '—'}</span>
                <span
                  className={`min-w-0 flex-1 truncate text-right ${self && kill.killer === playerId ? 'font-semibold text-accent' : ''}`}
                >
                  {names.get(kill.killer) ?? '—'}
                </span>
                {kill.headshot ? (
                  <HeadshotIcon aria-label={t`Headshot`} className="size-16 shrink-0" />
                ) : (
                  <span>→</span>
                )}
                <span
                  className={`min-w-0 flex-1 truncate ${self && kill.victim === playerId ? 'font-semibold text-red-600' : ''}`}
                >
                  {names.get(kill.victim) ?? '—'}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </>
  );
}

import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { Trans, useLingui } from '@lingui/react/macro';
import type { RoundScene, RoundMoment, RoundPick } from 'csdm/common/types/review-workspace';
import { TeamNumber } from 'csdm/common/types/counter-strike';
import type { ReviewPreview } from 'csdm/common/types/review-preview';
import { RendererClientMessageName } from 'csdm/server/messages/renderer-client-message-name';
import { useWebSocketClient } from 'csdm/ui/hooks/use-web-socket-client';
import { buildMatch2dViewerRoundPath, RoutePath } from 'csdm/ui/routes-paths';
import { useFormatDate } from 'csdm/ui/hooks/use-format-date';
import { ReviewButton } from './review-button';
import { RoundRadar } from './round-radar';
import { buildReviewPreviewFrames, describeSpacing } from './review-preview-frames';
import { sceneWindow, sharedInterval, sceneRecording } from './scene-window';
import { ReviewClipViewer } from './review-clip-viewer';

export function useMoments(): Record<RoundMoment['kind'], string> {
  const { t } = useLingui();
  return {
    'opening-kill': t`Opening kill`,
    'opening-death': t`Opening death`,
    kill: t`Kill`,
    death: t`Death`,
    'other-death': t`Death`,
    clutch: t`Clutch begins`,
    'team-flash': t`Friendly flash`,
    'enemy-flash': t`Opponent flashed`,
    'flash-assist': t`Flash assist`,
    plant: t`Plant`,
    defuse: t`Defuse`,
    trade: t`Trade kill`,
    start: t`Round start`,
    utility: t`Utility damage`,
    throw: t`First utility throw`,
  };
}
type Loaded = {
  spacing: ReturnType<typeof describeSpacing>;
  scene: RoundScene;
  preview: ReviewPreview;
  frames: ReturnType<typeof buildReviewPreviewFrames>;
};
export function RoundReplay({ round, onMoment }: { round: RoundPick; onMoment: (moment: RoundMoment) => void }) {
  const labels = useMoments();
  const { anchor } = round;
  const [compare, setCompare] = useState(false);
  const reference = round.lesson?.reference;
  const referenceRound = reference?.roundNumber;
  const comparison = compare && reference;
  return (
    <section
      data-review="review-panel"
      className="flex min-w-0 flex-col gap-12 rounded-16 border border-gray-300 bg-gray-100 p-16"
    >
      <div className="flex flex-wrap items-center justify-between gap-8">
        <h2 className="flex items-center gap-8 text-subtitle">
          <span className="font-semibold tabular-nums">R{round.roundNumber}</span>
          <span className="text-body-strong text-gray-600">{round.side === TeamNumber.CT ? 'CT' : 'T'}</span>
          <span className={round.won ? 'text-body-strong text-accent' : 'text-body-strong text-red-500'}>
            {round.won ? <Trans>Win</Trans> : <Trans>Loss</Trans>}
          </span>
        </h2>
        {reference && (
          <ReviewButton
            primary={Boolean(comparison)}
            pressed={Boolean(comparison)}
            onClick={() => {
              setCompare(!compare);
            }}
          >
            {comparison ? <Trans>Single replay</Trans> : <Trans>Compare with R{referenceRound}</Trans>}
          </ReviewButton>
        )}
      </div>
      <div className="flex flex-wrap gap-4">
        {round.moments.map((item, index) => (
          <button
            type="button"
            key={index}
            data-review="scene-tab"
            className="rounded-4 px-8 py-4 text-caption font-semibold"
            aria-pressed={item.kind === anchor.kind && item.tick === anchor.tick}
            onClick={() => {
              onMoment(item);
              setCompare(false);
            }}
          >
            {labels[item.kind]}{' '}
            {round.tickrate > 0 && (
              <span className="tabular-nums">+{((item.tick - round.startTick) / round.tickrate).toFixed(1)}s</span>
            )}
          </button>
        ))}
      </div>
      <Playback key={`${anchor.tick}:${anchor.kind}:${compare}`} scene={round} reference={comparison || undefined} />
    </section>
  );
}
function ComparisonNote({ clips }: { clips: Loaded[] }) {
  const { t } = useLingui();
  const [current, example] = clips.map((c) => c.spacing);
  if (!current || !example) return null;
  const difference =
    current.meters !== null && example.meters !== null
      ? Number(current.meters.toFixed(1)) - Number(example.meters.toFixed(1))
      : null;
  const distance = difference === null ? null : Math.abs(difference).toFixed(1);
  const delta = example.health - current.health;
  const hp = Math.abs(delta);
  let note: string;
  if (difference !== null && Math.abs(difference) >= 1) {
    note =
      difference > 0
        ? t`One second before the event, your nearest teammate was ${distance} m closer in the comparison round.`
        : t`One second before the event, your nearest teammate was ${distance} m closer in this round.`;
  } else if (Math.abs(delta) >= 10) {
    note =
      delta > 0
        ? t`One second before the event, you had ${hp} more HP in the comparison round.`
        : t`One second before the event, you had ${hp} more HP in this round.`;
  } else return null;
  return <p className="rounded-8 bg-accent-soft px-12 py-8 text-body-strong text-accent">{note}</p>;
}
function Playback({ scene, reference }: { scene: RoundScene; reference?: RoundScene }) {
  const { t } = useLingui();
  const labels = useMoments();
  const format = useFormatDate();
  const client = useWebSocketClient();
  const [retry, setRetry] = useState(0);
  const [clips, setClips] = useState<Loaded[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [time, setTime] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [playing, setPlaying] = useState(false);
  const [pov, setPov] = useState(false);
  const [queued, setQueued] = useState<'idle' | 'busy' | 'saved' | 'failed'>('idle');
  const scopes = useMemo(() => (reference ? [scene, reference] : [scene]), [scene, reference]);
  useEffect(() => {
    let disposed = false;
    void Promise.all(
      scopes.map(async (item) => {
        const payload = sceneWindow(item);
        if (!payload) throw new Error('Invalid time range');
        const preview = await client.send({ name: RendererClientMessageName.FetchReviewPreview, payload });
        const frames = buildReviewPreviewFrames(preview.positions);
        return {
          scene: item,
          preview,
          frames,
          spacing:
            item.anchor.kind === 'start'
              ? null
              : describeSpacing(frames, item.anchor.tick, preview.tickrate, item.steamId),
        };
      }),
    )
      .then((value) => {
        if (disposed) return;
        setClips(value);
        const range = sharedInterval(value.map((item) => ({ anchor: item.scene.anchor.tick, preview: item.preview })));
        if (range) setTime(Math.max(range.start, -2));
      })
      .catch((error) => {
        logger.error(error);
        if (!disposed) setFailed(true);
      });
    return () => {
      disposed = true;
    };
  }, [client, scopes, retry]);
  const range = useMemo(
    () =>
      clips ? sharedInterval(clips.map((item) => ({ anchor: item.scene.anchor.tick, preview: item.preview }))) : null,
    [clips],
  );
  useEffect(() => {
    if (!playing || !range) return;
    let last = performance.now();
    const timer = window.setInterval(() => {
      const now = performance.now();
      const elapsed = Math.min((now - last) / 1000, 0.2) * speed;
      last = now;
      setTime((value) => (value + elapsed >= range.end ? range.start : value + elapsed));
    }, 1000 / 30);
    return () => window.clearInterval(timer);
  }, [playing, speed, range]);
  const jump = (value: number) => {
    setTime(value);
    setPlaying(false);
  };
  const requests = scopes.map(sceneRecording).filter((item) => item !== null);
  const enqueue = async () => {
    setQueued('busy');
    try {
      await client.send({
        name: RendererClientMessageName.AddToRecordingQueue,
        payload: { clips: requests, includeOpponent: true },
      });
      setQueued('saved');
    } catch (error) {
      logger.error(error);
      setQueued('failed');
    }
  };
  return (
    <>
      {failed ? (
        <div className="flex items-center justify-between gap-8 py-24">
          <Trans>Could not load saved positions.</Trans>
          <ReviewButton
            onClick={() => {
              setRetry((value) => value + 1);
              setFailed(false);
            }}
          >
            <Trans>Retry</Trans>
          </ReviewButton>
        </div>
      ) : !clips ? (
        <p className="p-24" role="status">
          <Trans>Loading saved positions…</Trans>
        </p>
      ) : !range ? (
        <p className="p-16 text-gray-700">
          <Trans>No saved positions in this clip.</Trans>
        </p>
      ) : (
        <>
          {reference && <ComparisonNote clips={clips} />}
          <div
            data-review={reference ? 'compare-grid' : 'solo-radar'}
            className={reference ? 'grid grid-cols-2 gap-8' : undefined}
          >
            {clips.map(({ scene: item, preview, frames, spacing }, index) => (
              <div key={index} className="min-w-0">
                {reference && (
                  <div className="mb-8 flex flex-wrap items-center justify-between gap-4 text-caption text-gray-700">
                    <strong className="text-gray-900">
                      R{item.roundNumber} · {labels[item.anchor.kind]}
                    </strong>
                    <span>
                      {scene.checksum === item.checksum ? (
                        <Trans>Same match</Trans>
                      ) : (
                        format(item.date, { hour: undefined, minute: undefined, second: undefined })
                      )}{' '}
                      · {item.won ? <Trans>Win</Trans> : <Trans>Loss</Trans>}
                    </span>
                  </div>
                )}
                <RoundRadar
                  frames={frames}
                  tickrate={preview.tickrate}
                  tick={Math.floor(item.anchor.tick + time * preview.tickrate)}
                  mapName={item.mapName}
                  steamId={item.steamId}
                />
                {spacing && (
                  <p className="mt-8 flex flex-wrap items-center justify-center gap-8 text-caption text-gray-700 tabular-nums">
                    <span>
                      <Trans>1s before</Trans>
                    </span>
                    <strong>{spacing.health} HP</strong>
                    {spacing.meters !== null && (
                      <span>
                        <Trans>Nearest teammate</Trans> <strong>{spacing.meters.toFixed(1)} m</strong>
                      </span>
                    )}
                  </p>
                )}
              </div>
            ))}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-8 text-caption text-gray-600">
            <div data-review="radar-key" className="flex items-center gap-12">
              <span>
                <Trans>You</Trans>
              </span>
              <span>CT</span>
              <span>T</span>
            </div>
            {reference && (
              <span>
                <Trans>Both events at 0 s</Trans>
              </span>
            )}
            <span className="tabular-nums">{time.toFixed(2)} s</span>
          </div>
          <div data-review="play-controls" className="flex items-center gap-12">
            <button
              type="button"
              className="grid size-32 shrink-0 place-items-center rounded-full bg-accent text-on-accent"
              onClick={() => setPlaying(!playing)}
              aria-label={playing ? t`Pause` : t`Play`}
            >
              <svg className="size-16" viewBox="0 0 16 16" aria-hidden="true">
                <path fill="currentColor" d={playing ? 'M3 2h4v12H3zm6 0h4v12H9z' : 'M3 1l11 7-11 7z'} />
              </svg>
            </button>
            <input
              type="range"
              min={range.start}
              max={range.end}
              step="any"
              value={time}
              aria-label={t`Review clip time`}
              onChange={(event) => jump(Number(event.target.value))}
              className="min-w-0 flex-1 accent-accent"
            />
            <button className="text-body-strong" onClick={() => setSpeed(speed === 1 ? 0.5 : speed === 0.5 ? 2 : 1)}>
              {speed}×
            </button>
            <button className="text-body-strong text-accent" onClick={() => jump(0)}>
              <Trans>Event</Trans>
            </button>
          </div>
        </>
      )}
      <div className="flex flex-wrap items-center gap-12 border-t border-gray-300 pt-12 text-body-strong">
        {scopes.map((item, index) => (
          <Link
            key={index}
            className="text-accent"
            to={`${buildMatch2dViewerRoundPath(item.checksum, item.roundNumber)}?player=${item.steamId}&tick=${sceneWindow(item)?.startTick ?? item.startTick}`}
          >
            {reference ? (
              <>
                {index === 0 ? 'A' : 'B'} · {`R${item.roundNumber}`}
              </>
            ) : (
              <Trans>Open full round</Trans>
            )}{' '}
            ↗
          </Link>
        ))}
        {requests.length === scopes.length && (
          <>
            <button
              className="text-gray-700 hover:text-accent"
              onClick={() => {
                setPlaying(false);
                setPov(!pov);
              }}
            >
              {pov ? <Trans>Close POV</Trans> : <Trans>Watch real POV</Trans>}
            </button>
            {queued === 'saved' ? (
              <Link className="ml-auto text-accent" to={RoutePath.RecordingQueue}>
                <Trans>Open recording queue</Trans> →
              </Link>
            ) : (
              <button className="ml-auto text-accent" disabled={queued === 'busy'} onClick={() => void enqueue()}>
                {queued === 'failed' ? (
                  <Trans>Retry</Trans>
                ) : reference ? (
                  <Trans>Queue both clips</Trans>
                ) : (
                  <Trans>Add to recording queue</Trans>
                )}
              </button>
            )}
          </>
        )}
      </div>
      {pov && requests[0] && <ReviewClipViewer request={requests[0]} />}
    </>
  );
}

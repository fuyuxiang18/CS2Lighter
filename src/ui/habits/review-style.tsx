import React from 'react';
import { Link } from 'react-router';
import { Trans, useLingui } from '@lingui/react/macro';
import { TeamNumber } from 'csdm/common/types/counter-strike';
import type { ReviewInsightsSummary, StyleDimension } from 'csdm/common/types/review-insights';
import { RoutePath } from 'csdm/ui/routes-paths';
import { useReviewLabels } from './use-review-labels';

function StyleSummary({ dimension }: { dimension: StyleDimension }) {
  const { t } = useLingui();
  const { numerator, denominator } = dimension;
  const summaries: Record<StyleDimension['id'], string> = {
    'opening-participation': t`You were involved in the first elimination in ${numerator} of ${denominator} rounds.`,
    'trade-kill-share': t`${numerator} of your ${denominator} enemy kills were five-second trades.`,
    'utility-round-share': t`You threw utility in ${numerator} of ${denominator} rounds.`,
    survival: t`You stayed alive through ${numerator} of ${denominator} rounds.`,
    'clutch-exposure': t`You reached a 1vX situation in ${numerator} of ${denominator} rounds.`,
  };
  return <p className="text-body text-gray-800">{summaries[dimension.id]}</p>;
}

export function ReviewStyle({ insights }: { insights: ReviewInsightsSummary }) {
  const { t } = useLingui();
  const labels = useReviewLabels();
  return (
    <section className="flex min-w-0 flex-col gap-16 rounded-12 border border-gray-300 bg-gray-100 p-20">
      <div className="flex flex-wrap items-center justify-between gap-12">
        <h2 className="text-subtitle font-semibold">
          <Trans>Playing habits</Trans>
        </h2>
        <Link to={RoutePath.HabitsMaps} className="text-caption text-accent">
          <Trans>Explore map habits</Trans> →
        </Link>
      </div>
      <p className="text-caption text-gray-700">
        <Trans>Select a side's round to replay its most recent example.</Trans>
      </p>
      <div className="flex flex-col gap-8">
        {insights.style.map((dimension) => (
          <div key={dimension.id} className="grid min-w-0 items-center gap-16 rounded-8 bg-gray-75 p-16 lg:grid-cols-3">
            <div className="flex min-w-0 flex-col gap-4">
              <div className="flex flex-wrap items-center gap-8">
                <h3 className="text-body-strong" title={labels.style[dimension.id].detail}>
                  {labels.style[dimension.id].title}
                </h3>
                <strong className="text-accent tabular-nums">
                  {dimension.percentage === null ? '—' : `${dimension.percentage.toFixed(1)}%`}
                </strong>
              </div>
              {dimension.denominator > 0 && <StyleSummary dimension={dimension} />}
            </div>
            <div className="flex min-w-0 flex-col gap-8 lg:col-span-2">
              {insights.sides.map(({ side, dimensions }) => {
                const entry = dimensions.find((d) => d.id === dimension.id);
                if (!entry) return null;
                const team = side === TeamNumber.T ? 'T' : 'CT';
                const { percentage, numerator, denominator, example } = entry;
                return (
                  <div key={side} className="flex flex-wrap items-center gap-12 text-caption tabular-nums">
                    <span className="w-20 text-body-strong">{team}</span>
                    <div className="h-8 min-w-40 flex-1 overflow-hidden rounded-full bg-gray-300">
                      <div
                        data-review="style-bar"
                        data-side={team}
                        className="h-full rounded-full"
                        style={{ width: `${Math.min(100, Math.max(0, percentage ?? 0))}%` }}
                      />
                    </div>
                    <strong className="w-56 text-right text-body-strong">
                      {percentage === null ? '—' : `${percentage.toFixed(1)}%`}
                    </strong>
                    <span className="w-64 text-right text-gray-700">
                      {numerator} / {denominator}
                    </span>
                    <div data-review="style-example" className="text-right">
                      {example && (
                        <Link
                          className="text-accent hover:underline"
                          title={t`Replay latest example`}
                          to={`${RoutePath.Habits}?match=${example.checksum}&round=${example.roundNumber}${example.eventTick === null ? '' : `&tick=${example.eventTick}`}`}
                        >
                          {example.mapName.replace(/^de_/, '')} · {`R${example.roundNumber}`} ↗
                        </Link>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
      <details className="border-t border-gray-300 pt-12">
        <summary className="cursor-pointer text-caption text-gray-700">
          <Trans>Calculation details</Trans>
        </summary>
        <dl className="mt-12 flex flex-col gap-12 text-caption text-gray-700">
          {insights.style.map((dimension) => (
            <div key={dimension.id}>
              <dt className="font-semibold">{labels.style[dimension.id].title}</dt>
              <dd>{labels.style[dimension.id].detail}</dd>
            </div>
          ))}
        </dl>
      </details>
    </section>
  );
}

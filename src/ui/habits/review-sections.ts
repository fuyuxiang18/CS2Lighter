import { useLingui } from '@lingui/react/macro';
import { RoutePath } from 'csdm/ui/routes-paths';

const paths = {
  home: { d: 'M4 5h16v14H4z M10 9l5 3-5 3z' },
  matches: { d: 'M4 6h16v14H4z M8 4v4m8-4v4M4 11h16m-12 4h2m4 0h2' },
  deaths: { d: 'M8 20v-3a8 8 0 1 1 8 0v3H8Zm4-3v3M9 11v1m6-1v1' },
  duels: { d: 'M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0ZM2 12h6m8 0h6M12 2v6m0 8v6' },
  maps: { d: 'M3 5l6-2 6 3 6-2v15l-6 2-6-3-6 2V5Zm6-2v15m6 3V6' },
  overview: { d: 'M4 20V10h4v10H4Zm6 0V4h4v16h-4Zm6 0v-7h4v7h-4Z' },
  style: { d: 'M12 2l10 8-4 11H6L2 10Zm0 5 5 4-2 6H9l-2-6Z' },
  review: { d: 'M4 10a8 8 0 0 1 15-2l1 2m0-5v5h-5m5 4a8 8 0 0 1-15 2l-1-2m0 5v-5h5' },
  progress: { d: 'M5 21V4m0 1c5-6 9 4 15-1v10c-6 5-10-5-15 1' },
};
export function useReviewSections() {
  const { t } = useLingui();
  return {
    home: { title: t`After the match`, url: RoutePath.Habits, icon: paths.home.d },
    matches: {
      title: t`Match history`,
      url: RoutePath.HabitsMatches,
      icon: paths.matches.d,
    },
    deaths: {
      title: t`Every death`,
      url: RoutePath.HabitsDeaths,
      icon: paths.deaths.d,
    },
    duels: {
      title: t`Combat and POV`,
      url: RoutePath.HabitsDuels,
      icon: paths.duels.d,
    },
    maps: { title: t`Map habits`, url: RoutePath.HabitsMaps, icon: paths.maps.d },
    overview: {
      title: t`Personal stats`,
      url: RoutePath.HabitsStats,
      icon: paths.overview.d,
    },
    style: {
      title: t`My playing style`,
      url: RoutePath.HabitsStyle,
      icon: paths.style.d,
    },
    review: {
      title: t`Recurring patterns`,
      url: RoutePath.HabitsPatterns,
      icon: paths.review.d,
    },
    progress: {
      title: t`Training log`,
      url: RoutePath.HabitsProgress,
      icon: paths.progress.d,
    },
  };
}
export type ReviewPage = keyof ReturnType<typeof useReviewSections>;

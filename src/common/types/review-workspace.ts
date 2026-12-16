import type { DemoSource } from './counter-strike';
import type { PersonalMatchStats, PersonalMetrics, PersonalRoundStats, PersonalStatsSummary } from './personal-stats';
import type { FetchReviewInsightsPayload, ReviewCardId, ReviewInsightsSummary } from './review-insights';
export type WorkspaceRequest = FetchReviewInsightsPayload & {
  view: 'home' | 'insights' | 'stats' | 'index';
  checksum?: string;
};
export type RoundMoment = {
  kind:
    | 'opening-kill'
    | 'opening-death'
    | 'kill'
    | 'death'
    | 'other-death'
    | 'clutch'
    | 'team-flash'
    | 'enemy-flash'
    | 'flash-assist'
    | 'plant'
    | 'defuse'
    | 'trade'
    | 'start'
    | 'throw'
    | 'utility';
  tick: number;
};
export type RoundScene = Pick<PersonalMatchStats, 'checksum' | 'mapName' | 'date' | 'tickrate' | 'steamId'> &
  Pick<
    PersonalRoundStats,
    'roundNumber' | 'won' | 'side' | 'startTick' | 'economyType' | 'kills' | 'deaths' | 'damage'
  > & { anchor: RoundMoment };
type RoundLesson = {
  category: ReviewCardId;
  occurrences: number;
  opportunities: number;
  matches: number;
  reference: RoundScene | null;
};
export type RoundPick = RoundScene & {
  moments: RoundMoment[];
  lesson: RoundLesson | null;
  clutchOpponents: number | null;
  clutchWon: boolean;
  flashAssists: number;
  tradeKills: number;
  openingKill: boolean;
  openingDeath: boolean;
  tradeCovered: boolean;
};
export type MatchBrief = Pick<
  PersonalMatchStats,
  'checksum' | 'mapName' | 'date' | 'source' | 'result' | 'gameMode' | 'buildNumber' | 'demoRoundCount'
> & {
  metrics: PersonalMetrics;
  previous: { matches: number; adr: number | null; openingKills: number; openingAttempts: number };
  rounds: RoundPick[];
  picks: number[];
};
export type ReviewWorkspace = {
  sources: DemoSource[];
  maps: string[];
  library: { checksum: string; mapName: string; date: string; source: DemoSource }[];
  skipped: number;
  stats?: PersonalStatsSummary;
  insights?: ReviewInsightsSummary;
  brief?: MatchBrief;
  training?: ReviewInsightsSummary['training'];
};

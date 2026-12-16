export type DirectFolder = { path: string; includeSubFolders: boolean };
export type DirectFile = { id: string; path: string; entry?: string; size: number; modified: number; cached: boolean };
export type DirectLibrary = { files: DirectFile[]; issues: string[]; cacheBytes: number; cacheLimit: number };
export type DirectSide = 'T' | 'CT';
export type DirectKill = { tick: number; killer: string; victim: string; assister: string; headshot: boolean };
export type DirectRound = {
  number: number;
  startTick: number;
  endTick: number;
  decisionTick?: number;
  winner: DirectSide | '';
  players: { id: string; side: DirectSide; damage: number }[];
  kills: DirectKill[];
};
export type DirectSummary = {
  mapName: string;
  tickRate: number;
  players: { id: string; name: string }[];
  rounds: DirectRound[];
};
export type DirectFrame = {
  tick: number;
  players: { id: string; x: number; y: number; z: number; yaw: number; hp: number }[];
};
export type DirectReplay = { number: number; frames: DirectFrame[] };
export type DirectResult = { summary: DirectSummary; contentId: string; cached: boolean; cacheBytes: number };
export type DirectBridge = Pick<DirectReviewProps, 'scan' | 'read' | 'replay' | 'clearCache' | 'cancel'> & {
  databaseAvailable: () => Promise<boolean>;
  release: () => Promise<void>;
};
export type DirectReviewProps = {
  initialDemo?: string;
  folders: DirectFolder[];
  onFoldersChange: (folders: DirectFolder[]) => Promise<void>;
  scan: () => Promise<DirectLibrary>;
  read: (id: string, cachedOnly?: boolean) => Promise<DirectResult>;
  replay: (id: string, round: number) => Promise<DirectReplay>;
  clearCache: () => Promise<void>;
  cancel: () => Promise<void>;
  onOpenFull: () => void;
  onPickFolders: () => Promise<string[]>;
  locale: 'zh-CN' | 'en';
  onLocaleChange: (locale: 'zh-CN' | 'en') => Promise<void>;
};

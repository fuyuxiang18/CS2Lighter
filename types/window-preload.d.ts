import type { OpenDialogOptions, SaveDialogOptions, SaveDialogReturnValue, OpenDialogReturnValue } from 'electron';
import type fs from 'fs-extra';
import type {
  AiConfiguration,
  AiReportScope,
  AiReportState,
  AiResult,
  SaveAiConfiguration,
  AiVideoSource,
  VideoAiReviewState,
} from 'csdm/common/types/ai';
import type { ILogger } from 'csdm/node/logger';
import type { PreloadResult } from 'csdm/preload/preload-result';
import type { Settings } from 'csdm/node/settings/settings';
import type { UpdateSettingsOptions } from 'csdm/node/settings/update-settings';
import type { getMapRadarBase64 } from 'csdm/node/filesystem/maps/get-map-radar-base64';
import type { getMapLowerRadarBase64 } from 'csdm/node/filesystem/maps/get-map-lower-radar-base64';
import type { getMapThumbnailBase64 } from 'csdm/node/filesystem/maps/get-map-thumbnail-base64';
import type { Game, PremierRank, Rank } from 'csdm/common/types/counter-strike';
import type { writeTableState } from 'csdm/node/settings/table/write-table-state';
import type { readTableState } from 'csdm/node/settings/table/read-table-state';
import type { Argument } from 'csdm/common/types/argument';
import type { ElementToImageOptions } from 'csdm/preload/element-to-image';
import type { ThemeName } from 'csdm/common/types/theme-name';
import type { StartupBehavior } from 'csdm/common/types/startup-behavior';
import type { AppInformation } from 'csdm/node/get-app-information';
import type { getDemoAudioData } from 'csdm/preload/get-demo-audio-data';
import type { getDemoAudioFilePath } from 'csdm/node/demo/get-demo-audio-file-path';
import type { getCameraPreviewBase64 } from 'csdm/node/filesystem/cameras/get-camera-preview-base64';
import type { getImageInformation } from 'csdm/node/filesystem/get-image-information';

import type { DirectBridge } from 'csdm/common/types/direct-review';

declare global {
  interface PreloadApi {
    directReview: DirectBridge;
    getAiConfiguration: () => Promise<AiResult<AiConfiguration>>;
    saveAiConfiguration: (input: SaveAiConfiguration) => Promise<AiResult<AiConfiguration>>;
    getAiReport: (scope: AiReportScope) => Promise<AiResult<AiReportState>>;
    generateAiReport: (scope: AiReportScope, regenerate?: boolean) => Promise<AiResult<AiReportState>>;
    prepareVideoAiReview: (source: AiVideoSource, locale: 'zh-CN' | 'en') => Promise<AiResult<VideoAiReviewState>>;
    generateVideoAiReview: (preparationId: string, regenerate?: boolean) => Promise<AiResult<VideoAiReviewState>>;
    logger: ILogger;
    platform: NodeJS.Platform;
    isWindows: boolean;
    getAppInformation: () => AppInformation;
    isMac: boolean;
    isLinux: boolean;
    unknownImageFilePath: string;
    IMAGES_FOLDER_PATH: string;
    // Folder where the embedded PostgreSQL server stores its data.
    embeddedDatabaseFolderPath: string;
    embeddedDatabaseLogFilePath: string;
    ADDITIONAL_ARGUMENTS: string[];
    WEB_SOCKET_SERVER_PORT: number;
    getStartupArguments: () => Promise<Argument[]>;
    getTheme: () => Promise<ThemeName>;
    getWebFilePath: (file: File) => string;
    getSystemStartupBehavior: () => Promise<StartupBehavior>;
    updateSystemStartupBehavior: (behavior: StartupBehavior) => Promise<void>;
    clearStartupArguments: () => Promise<void>;
    getHlaeExecutablePath: () => Promise<string>;
    getFfmpegExecutablePath: () => Promise<string>;
    getVirtualDubExecutablePath: () => Promise<string>;
    parseSettingsFile: () => Promise<Settings>;
    updateSettings: (settings: DeepPartial<Settings>, options?: UpdateSettingsOptions) => Promise<Settings>;
    resetSettings: () => Promise<void>;
    writeJsonFile: (filePath: string, data: string) => Promise<PreloadResult<boolean>>;
    readTableState: typeof readTableState;
    writeTableState: typeof writeTableState;
    getCameraPreviewBase64: typeof getCameraPreviewBase64;
    getMapRadarBase64: typeof getMapRadarBase64;
    getMapLowerRadarBase64: typeof getMapLowerRadarBase64;
    getMapThumbnailBase64: typeof getMapThumbnailBase64;
    getImageInformation: typeof getImageInformation;
    getDefaultPlayerAvatar: () => string;
    getRankImageSrc: (rankNumber: Rank) => string;
    getPremierRankImageSrc: (rank: PremierRank) => string;
    pathExists: typeof fs.pathExists;
    getPathDirectoryName: (path: string) => string;
    getPathBasename: (path: string) => string;
    showMainWindow: () => void;
    onOpenDemoFile: (callback: (demoPath: string) => void) => () => void;
    onOpenSettings: (callback: () => void) => () => void;
    onToggleSettingsVisibility: (callback: () => void) => () => void;
    onShowAbout: (callback: () => void) => () => void;
    restartApp: () => void;
    reloadWindow: () => void;
    showSaveDialog: (options: SaveDialogOptions) => Promise<SaveDialogReturnValue>;
    showOpenDialog: (options: OpenDialogOptions) => Promise<OpenDialogReturnValue>;
    elementToImage: (options: ElementToImageOptions) => Promise<string | undefined>;
    browseToFolder: (folderPath: string) => void;
    browseToFile: (filePath: string) => void;
    localeChanged: (locale: string) => void;
    canGoBack: () => Promise<boolean>;
    canGoForward: () => Promise<boolean>;
    showTitleBarMenu: () => void;
    isWindowMaximized: () => Promise<boolean>;
    onWindowClose: (callback: () => void) => () => void;
    onWindowMaximized: (callback: () => void) => () => void;
    onWindowUnMaximized: (callback: () => void) => () => void;
    maximizeWindow: () => void;
    unMaximizeWindow: () => void;
    closeWindow: () => void;
    minimizeWindow: () => void;
    onNavigateToPendingDownloads: (callback: () => void) => () => void;
    onUpdateStateChanged: (
      callback: (state: import('csdm/common/types/app-update').AppUpdateState) => void,
    ) => () => void;
    getUpdateState: () => Promise<import('csdm/common/types/app-update').AppUpdateState>;
    checkForUpdates: () => Promise<import('csdm/common/types/app-update').AppUpdateState>;
    downloadUpdate: () => Promise<import('csdm/common/types/app-update').AppUpdateState>;
    installUpdate: () => Promise<import('csdm/common/types/app-update').AppUpdateState>;
    toggleAutoDownloadUpdates: (isEnabled: boolean) => void;
    getDemoAudioFilePath: typeof getDemoAudioFilePath;
    getDemoAudioData: typeof getDemoAudioData;
    getCounterStrikeLogFilePath: (game: Game) => Promise<PreloadResult<string>>;
    clearClipboard: () => Promise<void>;
    getClipboardText: () => Promise<string>;
    readImageFile: (imagePath: string) => Promise<Buffer<ArrayBuffer>>;
  }

  interface Window {
    csdm: PreloadApi;
  }
}

export {};

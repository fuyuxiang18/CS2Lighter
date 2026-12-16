import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { describe, expect, it, vi } from 'vite-plus/test';
import type { DirectReviewProps } from 'csdm/common/types/direct-review';
import { DirectReview } from './direct-review';
import { DirectLibraryPanel } from './direct-library';
import { MatchDesk } from './match-desk';
import type { OpenFile } from './direct-session';

function render(view: React.ReactElement) {
  const i18n = setupI18n({ locale: 'en', messages: { en: {} } });
  return renderToStaticMarkup(React.createElement(I18nProvider, { i18n }, view));
}
const file: OpenFile = {
  file: { id: 'a', path: 'D:/sample.zip', entry: 'sample.dem', size: 99, modified: 11, cached: false },
  result: {
    summary: {
      mapName: 'de_mirage',
      tickRate: 64,
      players: [{ id: '1', name: 'local-player' }],
      rounds: [
        {
          number: 7,
          startTick: 120,
          endTick: 1560,
          winner: 'CT',
          players: [{ id: '1', side: 'CT', damage: 77 }],
          kills: [],
        },
      ],
    },
    contentId: 'a',
    cached: false,
    cacheBytes: 75,
  },
};

describe('direct review without a database provider', () => {
  it('renders the empty shell without starting a read or a database', () => {
    const actions = vi.fn();
    const props: DirectReviewProps = {
      folders: [],
      locale: 'en',
      onFoldersChange: actions,
      scan: actions,
      read: actions,
      replay: actions,
      onLocaleChange: actions,
      cancel: actions,
      clearCache: actions,
      onPickFolders: actions,
      onOpenFull: actions,
    };
    const html = render(React.createElement(DirectReview, props));
    expect(html).toContain('<main');
    expect(html).toContain('<aside');
    expect(actions).not.toHaveBeenCalled();
  });
  it('offers only cached, unopened matches and leaves them untouched on startup', () => {
    const actions = vi.fn();
    const files = [
      { ...file.file, cached: true },
      { ...file.file, id: 'b', cached: true },
      { ...file.file, id: 'c' },
    ];
    const html = render(
      React.createElement(DirectLibraryPanel, {
        folders: [],
        locale: 'en',
        library: { files, issues: [], cacheBytes: 500, cacheLimit: 1024 },
        opened: [file],
        selected: [],
        current: 'a',
        busy: false,
        add: actions,
        save: actions,
        refresh: actions,
        select: actions,
        open: actions,
        clear: actions,
      }),
    );
    expect(html).toContain('Open saved summaries (1)');
    expect(actions).not.toHaveBeenCalled();
  });
  it('requires a player selection before showing individual metrics and loads no replay on render', () => {
    const actions = vi.fn();
    const desk = (playerId: string) =>
      render(
        React.createElement(MatchDesk, {
          current: file,
          matches: [file],
          playerId,
          bind: actions,
          busy: false,
          loadRound: actions,
          changeMatch: actions,
        }),
      );
    const choices = desk('');
    expect(choices).toContain('local-player');
    expect(choices).not.toContain('77.0');
    const selected = desk('1');
    expect(selected).toContain('MIRAGE');
    expect(selected).toContain('77.0');
    expect(selected).toContain('R7');
    expect(actions).not.toHaveBeenCalled();
  });
});

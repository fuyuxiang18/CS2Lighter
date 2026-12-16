import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';

const mocks = vi.hoisted(() => ({
  busy: vi.fn(),
  requests: vi.fn(),
  cli: vi.fn(),
  game: vi.fn(),
  disconnect: vi.fn(),
}));
vi.mock('csdm/server/idle-monitor/idle-monitor', () => ({ hasWorkInProgress: mocks.busy }));
vi.mock('csdm/server/server', () => ({
  getActiveRequestCount: mocks.requests,
  server: { getCliClientCount: mocks.cli, isGameConnected: mocks.game },
}));
vi.mock('./disconnect-database-connection-handler', () => ({ disconnectDatabaseConnectionHandler: mocks.disconnect }));
import { leaveFullLibrary } from './leave-full-library';

describe('switching back to direct review', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.busy.mockReturnValue(false);
    mocks.requests.mockReturnValue(1);
    mocks.cli.mockReturnValue(0);
    mocks.game.mockReturnValue(false);
  });

  it.each([
    ['background task', mocks.busy, true],
    ['another request', mocks.requests, 2],
    ['CLI client', mocks.cli, 1],
    ['connected game', mocks.game, true],
  ] as const)('keeps the full library running for a %s', async (_, condition, value) => {
    condition.mockReturnValue(value);
    await expect(leaveFullLibrary()).resolves.toBe(false);
    expect(mocks.disconnect).not.toHaveBeenCalled();
  });

  it('allows the current request to disconnect an idle database', async () => {
    await expect(leaveFullLibrary()).resolves.toBe(true);
    expect(mocks.disconnect).toHaveBeenCalledOnce();
  });

  it('does not signal a successful switch when shutdown fails', async () => {
    mocks.disconnect.mockRejectedValueOnce(new Error('shutdown failed'));
    await expect(leaveFullLibrary()).rejects.toThrow('shutdown failed');
  });
});

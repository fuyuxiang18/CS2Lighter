import { EventEmitter } from 'node:events';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vite-plus/test';

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn }));
vi.mock('csdm/node/filesystem/get-static-folder-path', () => ({ getStaticFolderPath: () => 'D:/static' }));
const { runReader } = await import('./parser');

const args = ['-input', 'D:/path & test/one.zip', '-entry', 'folder/a b.dem'];
const signal = new AbortController().signal;

function mockReader() {
  return Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: vi.fn() });
}

let child: ReturnType<typeof mockReader>;
beforeEach(() => {
  child = mockReader();
  spawn.mockReset().mockReturnValue(child);
});
afterEach(() => vi.useRealTimers());

describe('direct reader process ownership', () => {
  it('reads split UTF-8 JSON, passes arguments directly and creates no intermediate path', async () => {
    const result = runReader(args, signal);
    expect(spawn).toHaveBeenCalledWith(expect.stringMatching(/direct-review\.exe$/), args, {
      windowsHide: true,
      signal,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const data = Buffer.from('{"name":"测试"}');
    child.stdout.emit('data', data.subarray(0, 10));
    child.stdout.emit('data', data.subarray(10));
    child.emit('close', 0);
    await expect(result).resolves.toEqual({ name: '测试' });
  });
  it('does not launch after cancellation and waits for the owned process to close before rejecting', async () => {
    const controller = new AbortController();
    const result = runReader(args, controller.signal);
    const error = new Error('cancelled task');
    let closed = false;
    const check = result.catch((reason) => {
      expect(reason).toBe(error);
      expect(closed).toBe(true);
    });
    controller.abort(error);
    child.emit('error', error);
    await Promise.resolve();
    closed = true;
    child.emit('close', null);
    await check;
    await expect(runReader(args, controller.signal)).rejects.toBe(error);
    expect(spawn).toHaveBeenCalledTimes(1);
  });
  it('terminates an oversized response or a hung archive scan', async () => {
    vi.useFakeTimers();
    const result = runReader(args, signal);
    child.stdout.emit('data', Buffer.alloc(2 * 1024 ** 2 + 1));
    expect(child.kill).toHaveBeenCalledTimes(1);
    child.emit('close', null);
    await expect(result).rejects.toThrow('direct-limit');
    const list = runReader(['-list', ...args.slice(0, 2)], signal);
    vi.advanceTimersByTime(30_000);
    expect(child.kill).toHaveBeenCalledTimes(2);
    child.emit('close', null);
    await expect(list).rejects.toThrow('direct-limit');
  });
  it.each([
    ['SIZE_LIMIT', 'direct-limit'],
    ['INVALID_DEMO', 'direct-invalid'],
    ['MISSING_ENTRY', 'direct-stale'],
    ['arbitrary path or internal details', 'direct-invalid'],
  ])('maps reader failures without exposing private details (%s)', async (text, expected) => {
    const result = runReader(args, signal);
    child.stderr.emit('data', Buffer.from(text + '\n'));
    child.emit('close', 1);
    await expect(result).rejects.toThrow(expected);
  });
  it('does not accept malformed JSON or missing executables', async () => {
    const invalid = runReader(args, signal);
    child.stdout.emit('data', Buffer.from('not json'));
    child.emit('close', 0);
    await expect(invalid).rejects.toThrow('direct-invalid');
    const missing = runReader(args, signal);
    child.emit('error', new Error('ENOENT'));
    child.emit('close', -1);
    await expect(missing).rejects.toThrow('direct-unavailable');
  });
});

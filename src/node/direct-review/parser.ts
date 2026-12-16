import { spawn } from 'node:child_process';
import path from 'node:path';
import { getStaticFolderPath } from 'csdm/node/filesystem/get-static-folder-path';

const maxSummaryBytes = 2 * 1024 ** 2;
const maxReplayBytes = 12 * 1024 ** 2;

// The direct reader has no output directory. It owns only one process and emits a single JSON value.
export async function runReader(args: string[], signal: AbortSignal): Promise<unknown> {
  signal.throwIfAborted();
  const binary = path.join(getStaticFolderPath(), 'direct-review', 'direct-review.exe');
  const limit = args.includes('-round') ? maxReplayBytes : maxSummaryBytes;
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { windowsHide: true, signal, stdio: ['ignore', 'pipe', 'pipe'] });
    const buffers: Buffer[] = [];
    let length = 0;
    let diagnostic = '';
    let failure: string | undefined;
    const stop = () => {
      if (failure) return;
      failure = 'direct-limit';
      child.kill();
    };
    const timer = setTimeout(stop, args.includes('-list') ? 30_000 : 180_000);
    child.once('error', () => {
      failure ??= 'direct-unavailable';
    });
    child.stdout.on('error', stop);
    child.stderr.on('error', stop);
    child.stdout.on('data', (data: Buffer) => {
      length += data.length;
      if (length > limit) stop();
      else buffers.push(data);
    });
    child.stderr.on('data', (data: Buffer) => {
      if (diagnostic.length < 256) diagnostic += data.toString('utf8', 0, 256);
    });
    // Do not start another parse while the previous process is still releasing its file handle.
    child.once('close', (code) => {
      clearTimeout(timer);
      if (signal.aborted) return reject(signal.reason);
      if (failure) return reject(new Error(failure));
      if (code !== 0) {
        const reason = diagnostic.trim();
        if (reason === 'READ_ERROR' || reason === 'MISSING_ENTRY') return reject(new Error('direct-stale'));
        return reject(new Error(reason === 'SIZE_LIMIT' ? 'direct-limit' : 'direct-invalid'));
      }
      try {
        resolve(JSON.parse(Buffer.concat(buffers, length).toString('utf8')));
      } catch {
        reject(new Error('direct-invalid'));
      }
    });
  });
}

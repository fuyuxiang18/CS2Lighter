// @ts-check
import { execFile } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import path from 'node:path';

const cwd = fileURLToPath(new URL('../tools/direct-review/', import.meta.url));
const destination = fileURLToPath(new URL('../static/direct-review/', import.meta.url));
const run = promisify(execFile);
const tool = process.env.CS2LIGHTER_GO || 'go';
const options = {
  cwd,
  windowsHide: true,
  env: { ...process.env, CGO_ENABLED: '0', GOWORK: 'off' },
};

await mkdir(destination, { recursive: true });
await run(tool, ['test', '-mod=readonly', './...'], options);
const executable = process.platform === 'win32' ? 'direct-review.exe' : 'direct-review';
await run(
  tool,
  [
    'build',
    '-mod=readonly',
    '-buildvcs=false',
    '-trimpath',
    '-ldflags=-s -w',
    '-o',
    path.join(destination, executable),
    '.',
  ],
  options,
);

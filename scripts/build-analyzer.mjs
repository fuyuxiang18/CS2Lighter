import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, cp, chmod, rm, readFile, writeFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

// Keep the application's streaming CSDM row schema, while sharing the fixed-width decoder
// with death evidence. Only adapt the Go ID types. Never edit the shared Go module cache.
const moduleDir = fileURLToPath(new URL('../tools/analyzer/', import.meta.url));
const run = promisify(execFile);

export async function buildWindowsAnalyzer(destination) {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'lighter-csda-'));
  async function go(...args) {
    const { stdout } = await run(process.env.CS2LIGHTER_GO || 'go', args, {
      cwd: temp,
      windowsHide: true,
      env: { ...process.env, CGO_ENABLED: '0', GOWORK: 'off', GOOS: 'windows', GOARCH: 'amd64' },
    });
    return stdout.trim();
  }

  try {
    // Work on private copies. Keep the replacement relative, as Go embeds it even with -trimpath.
    for (const file of ['go.mod', 'go.sum']) {
      await cp(path.join(moduleDir, file), path.join(temp, file));
    }
    await go('mod', 'download');
    await go('mod', 'verify');
    const root = await go('list', '-mod=readonly', '-m', '-f', '{{.Dir}}', 'github.com/akiver/cs-demo-analyzer');
    if (!root) throw new Error('Analyzer source unavailable');
    for (const file of ['go.mod', 'pkg', 'internal', 'cmd']) {
      await cp(path.join(root, file), path.join(temp, 'src', file), { recursive: true });
    }
    await go('mod', 'edit', '-replace=github.com/akiver/cs-demo-analyzer=./src');
    const api = path.join(temp, 'src', 'pkg', 'api');
    for (const name of await readdir(api)) {
      if (!name.endsWith('.go') || name.endsWith('_test.go')) continue;
      const source = path.join(api, name);
      const original = await readFile(source, 'utf8');
      const updated = original
        .replaceAll('github.com/oklog/ulid/v2', 'github.com/markus-wa/demoinfocs-golang/v4/pkg/demoinfocs/common')
        .replaceAll('ulid.ULID', 'common.UniqueID')
        .replaceAll('projectile.UniqueID()', 'int64(projectile.UniqueID())')
        .replaceAll('inferno.UniqueID()', 'int64(inferno.UniqueID())')
        .replaceAll('.UniqueID2()', '.UniqueID()');
      if (updated === original) continue;
      await chmod(source, 0o644);
      await writeFile(source, updated);
    }
    await go(
      'build',
      '-mod=readonly',
      '-buildvcs=false',
      '-trimpath',
      '-ldflags=-s -w',
      '-o',
      path.resolve(destination),
      'github.com/akiver/cs-demo-analyzer/cmd/cli',
    );
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

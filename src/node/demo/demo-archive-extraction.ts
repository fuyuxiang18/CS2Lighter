import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { crc32 } from 'node:zlib';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { constants, createReadStream, createWriteStream } from 'node:fs';
import fs from 'fs-extra';
import StreamZip from 'node-stream-zip';
import { normalizeDemoPath } from 'csdm/common/normalize-demo-path';
import { type ArchiveFormat, isSingleStreamArchiveFormat } from 'csdm/common/types/archive-format';
import { createDecompressStream } from './create-decompress-stream';

export type DemoArchiveEntry = {
  // Name (path) of the .dem entry inside the archive. For single-stream archives (.gz/.bz2/.zst) it's the demo
  // file name.
  entryName: string;
  // Path where the demo is extracted on the filesystem, flat next to the archive.
  destinationPath: string;
  // Name (path) of the sibling .dem.info entry inside the archive, if any (Valve demos only).
  infoFileName?: string;
  size?: number;
};

const maxDemoSize = 2 * 1024 ** 3;
const maxInfoSize = 8 * 1024 ** 2;

export function buildArchiveSearchPatterns(formats: ArchiveFormat[], includeSubFolders: boolean): string[] {
  return formats.map((format) => {
    return includeSubFolders ? `**/*.${format}` : `*.${format}`;
  });
}

// Lists the demos held by the archive that are not yet extracted next to it.
// queuedDestinationPaths is used to avoid queuing the same destination path twice (e.g. two demos in different
// sub-folders of a .zip that flatten to the same destination path).
export async function getDemosToExtractFromArchive(
  archivePath: string,
  queuedDestinationPaths: Set<string> = new Set(),
): Promise<DemoArchiveEntry[]> {
  const extension = path.extname(archivePath).toLowerCase();

  // .zip may hold several demos. Extract them flat next to the archive so demos in sub-folders are also discovered.
  if (extension === '.zip') {
    const demosToExtract: DemoArchiveEntry[] = [];
    const zip = new StreamZip.async({ file: archivePath });
    try {
      const entries = await zip.entries();
      const destinationFolderPath = path.dirname(archivePath);

      for (const entry of Object.values(entries)) {
        if (entry.isDirectory || !entry.name.toLowerCase().endsWith('.dem')) {
          continue;
        }

        const baseName = path.win32.basename(entry.name);
        // Also reject drive-relative names, NTFS streams and Windows devices.
        if (/[<>:"|?*]/.test(baseName) || /^(?:con|prn|aux|nul|com\d|lpt\d)\./i.test(baseName)) continue;
        const destinationPath = path.join(destinationFolderPath, baseName);
        const key = normalizeDemoPath(destinationPath);
        // Different entries (e.g. same file name in different sub-folders) may flatten to the same destination path.
        // Skip the duplicates instead of letting one silently overwrite another during extraction.
        if (queuedDestinationPaths.has(key)) {
          continue;
        }

        const alreadyExtracted = await fs.pathExists(destinationPath);
        if (alreadyExtracted) {
          continue;
        }

        queuedDestinationPaths.add(key);

        const demoToExtract: DemoArchiveEntry = { entryName: entry.name, destinationPath, size: entry.size };

        // Valve demos may ship with a sibling .dem.info file holding match metadata, extract it too.
        const infoFileName = `${entry.name}.info`;
        if (entries[infoFileName]) {
          demoToExtract.infoFileName = infoFileName;
        }

        demosToExtract.push(demoToExtract);
      }
    } finally {
      await zip.close();
    }

    return demosToExtract;
  }

  // .gz/.bz2/.zst hold a single compressed demo; its extracted name is the archive name minus the compression
  // extension (e.g. match.dem.gz -> match.dem).
  const destinationPath = archivePath.slice(0, -extension.length);
  const isDemFile = destinationPath.toLowerCase().endsWith('.dem');
  const key = normalizeDemoPath(destinationPath);
  const isQueued = queuedDestinationPaths.has(key);
  if (!isDemFile || isQueued || (await fs.pathExists(destinationPath))) {
    return [];
  }

  queuedDestinationPaths.add(key);

  return [{ entryName: path.basename(destinationPath), destinationPath }];
}

async function extractFile(
  destination: string,
  mtime: Date,
  limit: number,
  write: (temp: string, guard: Transform) => Promise<void>,
  expected?: { size: number; crc: number },
) {
  const temp = path.join(path.dirname(destination), '.cs2lighter-' + randomUUID() + '.tmp');
  let bytes = 0;
  let checksum = 0;
  const guard = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      bytes += chunk.length;
      if (bytes > limit || (expected && bytes > expected.size)) {
        callback(new Error('Archive entry exceeds the extraction limit'));
        return;
      }
      if (expected) checksum = crc32(chunk, checksum);
      callback(null, chunk);
    },
  });
  try {
    await write(temp, guard);
    if (expected && (bytes !== expected.size || checksum !== expected.crc)) {
      throw new Error('Archive entry failed size or CRC validation');
    }
    await fs.utimes(temp, new Date(), mtime);
    // Two scanners or an external download can race us. Neither may replace an existing recording.
    try {
      await fs.link(temp, destination);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EEXIST') return;
      if (code !== 'EPERM' && code !== 'ENOSYS' && code !== 'ENOTSUP' && code !== 'EINVAL') throw error;
      await fs.copyFile(temp, destination, constants.COPYFILE_EXCL);
    }
  } finally {
    await fs.rm(temp, { force: true });
  }
}

async function extractZipEntry(zip: StreamZip.StreamZipAsync, name: string, destination: string, limit: number) {
  if (await fs.pathExists(destination)) return;
  const entry = await zip.entry(name);
  if (!entry || entry.isDirectory || entry.encrypted || entry.size > limit) {
    throw new Error('Missing, encrypted or oversized archive entry');
  }
  // ZIP DOS timestamps are local wall time. node-stream-zip constructs a UTC timestamp from those fields.
  const date = new Date(entry.time);
  const localTime = Number.isFinite(entry.time)
    ? new Date(
        date.getUTCFullYear(),
        date.getUTCMonth(),
        date.getUTCDate(),
        date.getUTCHours(),
        date.getUTCMinutes(),
        date.getUTCSeconds(),
      )
    : new Date();
  await extractFile(
    destination,
    localTime,
    limit,
    async (temp, guard) => {
      await pipeline(await zip.stream(entry), guard, createWriteStream(temp, { flags: 'wx' }));
    },
    { size: entry.size, crc: entry.crc },
  );
}

export async function extractDemosFromArchive(
  archivePath: string,
  demosToExtract: DemoArchiveEntry[],
  onExtractingDemo?: () => void,
): Promise<void> {
  if (demosToExtract.length === 0) {
    return;
  }

  const extension = path.extname(archivePath).toLowerCase();

  if (extension === '.zip') {
    const zip = new StreamZip.async({ file: archivePath });
    try {
      for (const { entryName, destinationPath, infoFileName } of demosToExtract) {
        onExtractingDemo?.();
        if (await fs.pathExists(destinationPath)) continue;
        await extractZipEntry(zip, entryName, destinationPath, maxDemoSize);
        if (infoFileName) await extractZipEntry(zip, infoFileName, destinationPath + '.info', maxInfoSize);
      }
    } finally {
      await zip.close();
    }

    return;
  }

  const [{ destinationPath }] = demosToExtract;
  onExtractingDemo?.();
  const format = extension.slice(1);
  if (!isSingleStreamArchiveFormat(format)) {
    throw new Error(`Unsupported archive format ${extension}`);
  }

  if (await fs.pathExists(destinationPath)) return;
  const { mtime } = await fs.stat(archivePath);
  await extractFile(destinationPath, mtime, maxDemoSize, async (temp, guard) => {
    await pipeline(
      createReadStream(archivePath),
      createDecompressStream(format),
      guard,
      createWriteStream(temp, { flags: 'wx' }),
    );
  });
}

import { describe, expect, it } from 'vite-plus/test';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import fs from 'node:fs/promises';
import { ZipArchive } from 'archiver';
import { extractDemosFromArchive, getDemosToExtractFromArchive } from './demo-archive-extraction';

describe('Demo archive extraction', () => {
  const demoContent = 'PBDEMS2 fake demo content';

  async function zipBytes() {
    const zip = new ZipArchive({ store: true });
    const chunks: Buffer[] = [];
    zip.on('data', (chunk: Buffer) => chunks.push(chunk));
    const date = new Date('2026-12-14T01:04:24Z');
    zip.append(demoContent, { name: 'demo/match.dem', date });
    zip.append('unrelated', { name: 'demo/notes.txt', date });
    zip.append('new metadata', { name: 'demo/match.dem.info', date });
    zip.append('duplicate', { name: 'other/match.dem', date });
    await zip.finalize();
    return Buffer.concat(chunks);
  }

  // Creates the archive in a temporary folder deleted once the test is done, whether it succeeded or not.
  async function withArchive(fileName: string, bytes: Buffer, test: (archivePath: string) => Promise<void>) {
    const folderPath = await fs.mkdtemp(path.join(os.tmpdir(), 'csdm-archive-'));
    try {
      const archivePath = path.join(folderPath, fileName);
      await fs.writeFile(archivePath, bytes);
      await test(archivePath);
    } finally {
      await fs.rm(folderPath, { recursive: true, force: true });
    }
  }

  it('given a .zst archive, when listing its demos, then the demo is queued next to the archive', async () => {
    // Given
    const archiveBytes = zlib.zstdCompressSync(Buffer.from(demoContent));

    await withArchive('match.dem.zst', archiveBytes, async (archivePath) => {
      // When
      const demosToExtract = await getDemosToExtractFromArchive(archivePath);

      // Then
      expect(demosToExtract).toHaveLength(1);
      expect(demosToExtract[0].destinationPath).toBe(archivePath.slice(0, -'.zst'.length));
    });
  });

  it('flattens a ZIP once, preserves the original demo date and never overwrites adjacent metadata', async () => {
    await withArchive('完美.ZIP', await zipBytes(), async (archivePath) => {
      const entries = await getDemosToExtractFromArchive(archivePath);
      expect(entries).toHaveLength(1);
      const destination = entries[0].destinationPath;
      expect(entries[0].size).toBe(Buffer.byteLength(demoContent));
      await fs.writeFile(destination + '.info', 'existing metadata');
      await extractDemosFromArchive(archivePath, entries);
      expect(await fs.readFile(destination, 'utf8')).toBe(demoContent);
      expect((await fs.stat(destination)).mtime).toEqual(new Date(2026, 11, 14, 1, 4, 24));
      expect(await fs.readFile(destination + '.info', 'utf8')).toBe('existing metadata');
      expect(await getDemosToExtractFromArchive(archivePath)).toEqual([]);
      expect(await fs.readdir(path.dirname(archivePath))).toHaveLength(3);
    });
  });

  it('leaves no output after a ZIP checksum mismatch and keeps pre-existing adjacent files', async () => {
    const bytes = await zipBytes();
    const contentOffset = bytes.indexOf(demoContent);
    expect(contentOffset).toBeGreaterThan(0);
    bytes[contentOffset] ^= 1;
    await withArchive('bad.zip', bytes, async (archivePath) => {
      const entries = await getDemosToExtractFromArchive(archivePath);
      const destination = entries[0].destinationPath;
      await fs.writeFile(destination + '.info', 'keep');
      await expect(extractDemosFromArchive(archivePath, entries)).rejects.toThrow();
      expect(await fs.readFile(destination + '.info', 'utf8')).toBe('keep');
      expect(await fs.readdir(path.dirname(archivePath))).toHaveLength(2);
    });
  });

  it('does not replace a demo created between scanning and extracting a ZIP', async () => {
    await withArchive('a.zip', await zipBytes(), async (archivePath) => {
      const entries = await getDemosToExtractFromArchive(archivePath);
      await fs.writeFile(entries[0].destinationPath, 'user data');
      await extractDemosFromArchive(archivePath, entries);
      expect(await fs.readFile(entries[0].destinationPath, 'utf8')).toBe('user data');
      expect(await fs.readdir(path.dirname(archivePath))).toHaveLength(2);
    });
  });

  it('given a .zst archive, when extracting it, then the demo is decompressed', async () => {
    // Given
    const archiveBytes = zlib.zstdCompressSync(Buffer.from(demoContent));

    await withArchive('match.dem.zst', archiveBytes, async (archivePath) => {
      // When
      const demosToExtract = await getDemosToExtractFromArchive(archivePath);
      await extractDemosFromArchive(archivePath, demosToExtract);

      // Then
      const extractedContent = await fs.readFile(demosToExtract[0].destinationPath, 'utf8');
      expect(extractedContent).toBe(demoContent);
    });
  });

  it('given a .gz archive, when extracting it, then the demo is decompressed', async () => {
    // Given
    const archiveBytes = zlib.gzipSync(Buffer.from(demoContent));

    await withArchive('match.dem.gz', archiveBytes, async (archivePath) => {
      // When
      const demosToExtract = await getDemosToExtractFromArchive(archivePath);
      await extractDemosFromArchive(archivePath, demosToExtract);

      // Then
      const extractedContent = await fs.readFile(demosToExtract[0].destinationPath, 'utf8');
      expect(extractedContent).toBe(demoContent);
    });
  });

  it('given a .zst archive that does not hold a demo, when listing its demos, then nothing is queued', async () => {
    // Given
    const archiveBytes = zlib.zstdCompressSync(Buffer.from(demoContent));

    await withArchive('notes.txt.zst', archiveBytes, async (archivePath) => {
      // When
      const demosToExtract = await getDemosToExtractFromArchive(archivePath);

      // Then
      expect(demosToExtract).toHaveLength(0);
    });
  });

  it('given a .zst archive already extracted, when listing its demos, then nothing is queued', async () => {
    // Given
    const archiveBytes = zlib.zstdCompressSync(Buffer.from(demoContent));

    await withArchive('match.dem.zst', archiveBytes, async (archivePath) => {
      await fs.writeFile(archivePath.slice(0, -'.zst'.length), demoContent);

      // When
      const demosToExtract = await getDemosToExtractFromArchive(archivePath);

      // Then
      expect(demosToExtract).toHaveLength(0);
    });
  });

  it('given a corrupted .zst archive, when extracting it, then it throws and leaves no temporary file', async () => {
    // Given
    const archiveBytes = Buffer.from('not a zstd archive');

    await withArchive('match.dem.zst', archiveBytes, async (archivePath) => {
      // When
      const demosToExtract = await getDemosToExtractFromArchive(archivePath);
      const extraction = extractDemosFromArchive(archivePath, demosToExtract);

      // Then
      await expect(extraction).rejects.toThrow();
      const fileNames = await fs.readdir(path.dirname(archivePath));
      expect(fileNames).toStrictEqual(['match.dem.zst']);
    });
  });
});

import path from 'node:path';
import fs from 'fs-extra';
import { normalizeDemoPath } from 'csdm/common/normalize-demo-path';
import { ArchiveFormat } from 'csdm/common/types/archive-format';
import {
  getDemosToExtractFromArchive,
  extractDemosFromArchive,
  type DemoArchiveEntry,
} from 'csdm/node/demo/demo-archive-extraction';
import { DemoFileReadiness, getDemoFileFingerprint } from './demo-file-readiness';

type Archive = { fingerprint: string; entries: DemoArchiveEntry[]; error?: string };
type Candidate = { archivePath: string; entry: DemoArchiveEntry; archive: Archive };

/** Cache the archive directory, not demo contents. A changing download has to settle before extraction. */
export class DemoArchiveInbox {
  private archives = new Map<string, Archive>();
  private readiness = new DemoFileReadiness();

  clear() {
    this.archives.clear();
    this.readiness.clear();
  }

  retry() {
    for (const [file, archive] of this.archives) {
      if (archive.error) this.archives.delete(file);
    }
  }

  async inspect(files: Set<string>, formats: ArchiveFormat[], stableForMs: number) {
    const jobs = new Map<string, Candidate>();
    const offers = new Map<string, number>();
    const failures = new Map<string, string>();
    this.readiness.removeMissingFiles(files);
    for (const filePath of this.archives.keys()) {
      if (!files.has(filePath)) this.archives.delete(filePath);
    }
    let checking = 0;
    for (const archivePath of files) {
      const extension = path.extname(archivePath).slice(1).toLowerCase();
      if (extension === 'dem') continue;
      const enabled = formats.some((format) => format === extension);
      if (!enabled && extension !== ArchiveFormat.Zip) continue;
      let fingerprint: string;
      try {
        const stats = await fs.stat(archivePath);
        if (!stats.isFile()) continue;
        fingerprint = getDemoFileFingerprint(stats);
      } catch (error) {
        if (enabled) failures.set(archivePath, String(error));
        continue;
      }
      const ready = this.readiness.isReady(archivePath, fingerprint, Date.now(), stableForMs);
      let archive = this.archives.get(archivePath);
      // Inspectable metadata is enough for a size estimate. Never extract a file still being written.
      if (archive?.fingerprint !== fingerprint) {
        try {
          archive = { fingerprint, entries: await getDemosToExtractFromArchive(archivePath) };
        } catch (error) {
          archive = { fingerprint, entries: [], error: String(error) };
        }
        this.archives.set(archivePath, archive);
      }
      if (enabled && !ready && (archive.error || archive.entries.length)) checking += 1;
      if (archive.error && enabled && ready) failures.set(archivePath, archive.error);
      for (const entry of archive.entries) {
        const destination = normalizeDemoPath(entry.destinationPath);
        if (files.has(destination)) continue;
        if (!enabled) {
          offers.set(destination, entry.size ?? 0);
        } else if (ready && !archive.error && !jobs.has(destination)) {
          jobs.set(destination, { archivePath, entry, archive });
        }
      }
    }
    const offer =
      offers.size > 0 ? { count: offers.size, bytes: [...offers.values()].reduce((a, b) => a + b, 0) } : undefined;
    return { jobs, offer, failures, checking };
  }

  async extract({ archive, archivePath, entry }: Candidate) {
    try {
      if (archive.fingerprint !== getDemoFileFingerprint(await fs.stat(archivePath))) {
        throw new Error('Archive changed before extraction');
      }
      await extractDemosFromArchive(archivePath, [entry]);
    } catch (error) {
      archive.error = String(error);
      throw error;
    }
  }
}

import { createHash } from 'node:crypto';
import type { FileHandle } from 'node:fs/promises';
import { promisify } from 'node:util';
import { deflateRaw, inflateRaw } from 'node:zlib';
import type { CachedPlayerHabits, DemoDataCache } from 'csdm/common/types/demo-data-cache';
import type { PersonalMatchStats } from 'csdm/common/types/personal-stats';

const compress = promisify(deflateRaw);
const decompress = promisify(inflateRaw);
const maxHeader = 256 * 1024;
const maxSection = 32 * 1024 ** 2;
const maxDecoded = 128 * 1024 ** 2;
const prefix = '{"index":';
const separator = ',\n"data":"';
const suffix = '"}';

export type CacheSelection = { steamId: string; section: 'metrics' | 'habits' };
type Section = CacheSelection & { length: number; hash: string; decoded: number };
type Header = Omit<DemoDataCache, 'habitsBySteamId' | 'metrics' | 'contentHash'> & {
  codec: 'deflate-1';
  sections: Section[];
};

function hash(data: string) {
  return createHash('sha256').update(data).digest('hex');
}

// A short JSON index followed by a single ASCII payload. Compressed sections are
// independently addressable. Paths and player names are never used as byte offsets.
export async function encodeIndexedCache(cache: DemoDataCache) {
  const { metrics, habitsBySteamId, ...metadata } = cache;
  delete metadata.contentHash;
  const sections: Section[] = [];
  const payloads: string[] = [];
  let decodedBytes = 0;
  async function add(section: Section['section'], steamId: string, value: unknown) {
    const json = JSON.stringify(value);
    const decoded = Buffer.byteLength(json);
    decodedBytes += decoded;
    if (decoded > maxSection || decodedBytes > maxDecoded)
      throw new Error('Demo summary exceeds the decoded size limit');
    const data = (await compress(json, { level: 3 })).toString('base64');
    sections.push({ steamId, section, length: data.length, hash: hash(data), decoded });
    payloads.push(data);
  }
  for (const player of metrics) await add('metrics', player.steamId, player);
  for (const [steamId, habits] of Object.entries(habitsBySteamId)) await add('habits', steamId, habits);
  const index: Header = { ...metadata, codec: 'deflate-1', sections };
  const header = JSON.stringify(index);
  const start = prefix + header + ',"contentHash":"' + hash(header) + '"' + separator;
  if (Buffer.byteLength(start) > maxHeader) throw new Error('Demo summary index exceeds the size limit');
  return start + payloads.join('') + suffix;
}

async function readBytes(handle: FileHandle, start: number, length: number) {
  const bytes = Buffer.alloc(length);
  let offset = 0;
  while (offset < length) {
    const read = await handle.read(bytes, offset, length - offset, start + offset);
    if (read.bytesRead === 0) throw new SyntaxError('Truncated demo summary');
    offset += read.bytesRead;
  }
  return bytes;
}

function corrupt(): never {
  throw new SyntaxError('Damaged demo summary');
}

function validateSection(section: Section) {
  if (
    !section ||
    typeof section.steamId !== 'string' ||
    !['metrics', 'habits'].includes(section.section) ||
    !Number.isSafeInteger(section.length) ||
    section.length <= 0 ||
    section.length > maxSection * 2 ||
    !Number.isSafeInteger(section.decoded) ||
    section.decoded <= 0 ||
    section.decoded > maxSection ||
    typeof section.hash !== 'string' ||
    !/^[a-f0-9]{64}$/.test(section.hash)
  )
    corrupt();
}

/** null means legacy JSON. Invalid indexed files must never be interpreted as legacy data. */
export async function readIndexedCache(
  handle: FileHandle,
  size: number,
  checksum: string,
  schemaVersion: number,
  selection?: CacheSelection,
): Promise<{ cache: DemoDataCache; decodedBytes: number } | null> {
  let head = await readBytes(handle, 0, Math.min(size, 4096));
  if (!head.subarray(0, prefix.length).equals(Buffer.from(prefix))) return null;
  let end = head.indexOf(separator);
  if (end === -1 && size > head.length) {
    head = await readBytes(handle, 0, Math.min(size, maxHeader));
    end = head.indexOf(separator);
  }
  if (end === -1) corrupt();
  const { index, contentHash } = JSON.parse(head.subarray(0, end).toString('utf8') + '}') as {
    index: Header;
    contentHash: string;
  };
  if (
    !index ||
    index.codec !== 'deflate-1' ||
    index.format !== 'cs2-parser-demo-data' ||
    index.schemaVersion !== schemaVersion ||
    index.checksum !== checksum ||
    index.match?.checksum !== checksum ||
    typeof index.revision !== 'string' ||
    !Array.isArray(index.sections) ||
    hash(JSON.stringify(index)) !== contentHash
  )
    corrupt();
  const dataStart = end + separator.length;
  const seen = new Set<string>();
  let total = dataStart,
    decodedTotal = 0;
  const spans: { section: Section; offset: number }[] = [];
  for (const section of index.sections) {
    validateSection(section);
    const key = section.section + ':' + section.steamId;
    if (seen.has(key)) corrupt();
    seen.add(key);
    if (!selection || (selection.section === section.section && selection.steamId === section.steamId))
      spans.push({ section, offset: total });
    total += section.length;
    decodedTotal += section.decoded;
  }
  if (
    decodedTotal > maxDecoded ||
    total + suffix.length !== size ||
    (await readBytes(handle, total, suffix.length)).toString() !== suffix
  )
    corrupt();

  const metrics: PersonalMatchStats[] = [];
  const habits: [string, CachedPlayerHabits][] = [];
  let decodedBytes = dataStart;
  // For full reads, fetch the payload once. A player request needs one small section.
  const body = selection ? undefined : await readBytes(handle, dataStart, total - dataStart);
  for (const { section, offset } of spans) {
    const raw = body
      ? body.subarray(offset - dataStart, offset - dataStart + section.length)
      : await readBytes(handle, offset, section.length);
    const encoded = raw.toString('utf8');
    if (hash(encoded) !== section.hash) corrupt();
    const decoded = await decompress(Buffer.from(encoded, 'base64'), { maxOutputLength: section.decoded }).catch(
      corrupt,
    );
    if (decoded.length !== section.decoded) corrupt();
    decodedBytes += decoded.length;
    const value = JSON.parse(decoded.toString('utf8'));
    if (section.section === 'metrics') {
      if (value?.steamId !== section.steamId || value.checksum !== checksum || !Array.isArray(value.rounds)) corrupt();
      metrics.push(value);
    } else {
      if (![value?.all, value?.ct, value?.t].every((item) => item?.steamId === section.steamId)) corrupt();
      habits.push([section.steamId, value]);
    }
  }
  const { codec: _codec, sections: _sections, ...metadata } = index;
  return { cache: { ...metadata, contentHash, metrics, habitsBySteamId: Object.fromEntries(habits) }, decodedBytes };
}

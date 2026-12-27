/**
 * Minimal streaming ZIP for project backups (M04.8–M04.9).
 *
 * Writer: entry data streams through CompressionStream('deflate-raw') with a
 * data descriptor (bit 3), so sizes/CRC are known only after the data is
 * emitted — no whole-entry buffering on the write path.
 * Reader: back-ups arrive as a Blob (file picker), so the reader parses the
 * end-of-central-directory + central directory for exact compressed sizes and
 * CRCs, then inflates each entry with bounded reads. No descriptor guessing.
 *
 * Deliberately narrow: UTF-8 names, no ZIP64, no encryption, no multi-disk.
 * Entry-count/size limits are enforced by the caller.
 */

const LOCAL_SIG = 0x04034b50;
const DESCRIPTOR_SIG = 0x08074b50;
const CENTRAL_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;
const FLAG_UTF8 = 0x0800;
const FLAG_DESCRIPTOR = 0x0008;
const METHOD_STORE = 0;
const METHOD_DEFLATE = 8;

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array, seed = 0): number {
  let crc = ~seed;
  for (let i = 0; i < data.length; i += 1) {
    crc = crcTable[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return ~crc >>> 0;
}

export interface ZipEntryInput {
  name: string;
  data: AsyncIterable<Uint8Array> | Uint8Array;
  /** false stores uncompressed (small JSON blobs). */
  compress?: boolean;
}

async function* asAsyncIterable(
  data: AsyncIterable<Uint8Array> | Uint8Array
): AsyncGenerator<Uint8Array> {
  if (data instanceof Uint8Array) {
    yield data;
    return;
  }
  yield* data;
}

function localHeader(nameBytes: Uint8Array, method: number): Uint8Array {
  const header = new Uint8Array(30 + nameBytes.length);
  const view = new DataView(header.buffer);
  view.setUint32(0, LOCAL_SIG, true);
  view.setUint16(4, 20, true);
  view.setUint16(6, FLAG_UTF8 | FLAG_DESCRIPTOR, true);
  view.setUint16(8, method, true);
  view.setUint16(10, 0, true); // time
  view.setUint16(12, 0, true); // date
  view.setUint32(14, 0, true); // crc via descriptor
  view.setUint32(18, 0, true);
  view.setUint32(22, 0, true);
  view.setUint16(26, nameBytes.length, true);
  view.setUint16(28, 0, true);
  header.set(nameBytes, 30);
  return header;
}

interface CentralRecord {
  nameBytes: Uint8Array;
  method: number;
  crc: number;
  compressedSize: number;
  uncompressedSize: number;
  offset: number;
}

function centralRecordBytes(record: CentralRecord): Uint8Array {
  const entry = new Uint8Array(46 + record.nameBytes.length);
  const view = new DataView(entry.buffer);
  view.setUint32(0, CENTRAL_SIG, true);
  view.setUint16(4, 20, true);
  view.setUint16(6, 20, true);
  view.setUint16(8, FLAG_UTF8 | FLAG_DESCRIPTOR, true);
  view.setUint16(10, record.method, true);
  view.setUint32(16, record.crc, true);
  view.setUint32(20, record.compressedSize, true);
  view.setUint32(24, record.uncompressedSize, true);
  view.setUint16(28, record.nameBytes.length, true);
  view.setUint32(42, record.offset, true);
  entry.set(record.nameBytes, 46);
  return entry;
}

/** Stream a complete ZIP archive; entries are yielded in order. */
export async function* writeZip(entries: AsyncIterable<ZipEntryInput>): AsyncGenerator<Uint8Array> {
  const central: CentralRecord[] = [];
  let offset = 0;

  for await (const entry of entries) {
    const nameBytes = new TextEncoder().encode(entry.name);
    const compress = entry.compress !== false;
    const method = compress ? METHOD_DEFLATE : METHOD_STORE;

    const header = localHeader(nameBytes, method);
    const headerOffset = offset;
    yield header;
    offset += header.length;

    let hash = 0;
    let rawSize = 0;
    let compressedSize = 0;

    if (compress) {
      const stream = new CompressionStream('deflate-raw');
      const writer = stream.writable.getWriter();
      const reader = stream.readable.getReader();
      const pump = (async () => {
        for await (const chunk of asAsyncIterable(entry.data)) {
          hash = crc32(chunk, hash);
          rawSize += chunk.length;
          await writer.write(chunk as unknown as BufferSource);
        }
        await writer.close();
      })();
      pump.catch(() => {
        // Reader loop below surfaces the failure.
      });
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            compressedSize += value.length;
            yield value;
          }
        }
        await pump;
      } catch (error) {
        await reader.cancel().catch(() => {});
        throw error;
      } finally {
        writer.close().catch(() => {});
      }
    } else {
      for await (const chunk of asAsyncIterable(entry.data)) {
        hash = crc32(chunk, hash);
        rawSize += chunk.length;
        compressedSize += chunk.length;
        yield chunk;
      }
    }

    const descriptor = new Uint8Array(16);
    const dview = new DataView(descriptor.buffer);
    dview.setUint32(0, DESCRIPTOR_SIG, true);
    dview.setUint32(4, hash, true);
    dview.setUint32(8, compressedSize, true);
    dview.setUint32(12, rawSize, true);
    yield descriptor;
    offset += compressedSize + descriptor.length;

    central.push({
      nameBytes,
      method,
      crc: hash,
      compressedSize,
      uncompressedSize: rawSize,
      offset: headerOffset
    });
  }

  const centralStart = offset;
  for (const record of central) {
    const bytes = centralRecordBytes(record);
    yield bytes;
    offset += bytes.length;
  }
  const eocd = new Uint8Array(22);
  const eview = new DataView(eocd.buffer);
  eview.setUint32(0, EOCD_SIG, true);
  eview.setUint16(8, central.length, true);
  eview.setUint16(10, central.length, true);
  eview.setUint32(12, offset - centralStart, true);
  eview.setUint32(16, centralStart, true);
  yield eocd;
}

/** Random-access byte source (Blob-backed). */
export interface ByteSource {
  read(position: number, length: number): Promise<Uint8Array>;
}

export function blobSource(blob: Blob): ByteSource {
  return {
    async read(position, length) {
      const slice = blob.slice(position, position + length);
      return new Uint8Array(await slice.arrayBuffer());
    }
  };
}

export class ZipFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZipFormatError';
  }
}

export interface ZipLimits {
  maxEntries: number;
  maxEntryBytes: number;
  maxTotalBytes: number;
}

export interface RawZipEntry {
  name: string;
  data: Uint8Array;
  crc: number;
}

export interface ZipEntryInfo {
  name: string;
  method: number;
  crc: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

/**
 * Parse end-of-central-directory + central directory. Exact sizes/CRCs come
 * from here before any inflate work — this is the M04.9 validation spine.
 */
export async function readCentralDirectory(
  source: ByteSource,
  size: number,
  limits: ZipLimits
): Promise<ZipEntryInfo[]> {
  if (size < 22) throw new ZipFormatError('archive too small');
  const tailLength = Math.min(size, 64 * 1024 + 22);
  const tail = await source.read(size - tailLength, tailLength);
  let eocdAt = -1;
  for (let i = tail.length - 22; i >= 0; i -= 1) {
    const view = new DataView(tail.buffer, tail.byteOffset + i, 22);
    if (view.getUint32(0, true) === EOCD_SIG) {
      const commentLen = view.getUint16(20, true);
      if (i + 22 + commentLen === tail.length) {
        eocdAt = i;
        break;
      }
    }
  }
  if (eocdAt < 0) throw new ZipFormatError('end-of-central-directory not found');
  const eocd = new DataView(tail.buffer, tail.byteOffset + eocdAt, 22);
  const entryCount = eocd.getUint16(10, true);
  const centralSize = eocd.getUint32(12, true);
  const centralStart = eocd.getUint32(16, true);
  if (entryCount > limits.maxEntries) throw new ZipFormatError('too many entries');
  if (centralStart + centralSize > size) {
    throw new ZipFormatError('central directory out of range');
  }

  const central = await source.read(centralStart, centralSize);
  if (central.length < centralSize) throw new ZipFormatError('truncated central directory');
  const entries: ZipEntryInfo[] = [];
  let cursor = 0;
  let totalBytes = 0;
  for (let index = 0; index < entryCount; index += 1) {
    if (cursor + 46 > central.length) throw new ZipFormatError('truncated central record');
    const view = new DataView(central.buffer, central.byteOffset + cursor, 46);
    if (view.getUint32(0, true) !== CENTRAL_SIG) {
      throw new ZipFormatError('bad central record signature');
    }
    const flags = view.getUint16(8, true);
    const method = view.getUint16(10, true);
    const crc = view.getUint32(16, true);
    const compressedSize = view.getUint32(20, true);
    const uncompressedSize = view.getUint32(24, true);
    const nameLen = view.getUint16(28, true);
    const extraLen = view.getUint16(30, true);
    const commentLen = view.getUint16(32, true);
    const localHeaderOffset = view.getUint32(42, true);
    if (flags & 0x0001) throw new ZipFormatError('encrypted entries are not supported');
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff) {
      throw new ZipFormatError('ZIP64 archives are not supported');
    }
    if (method !== METHOD_STORE && method !== METHOD_DEFLATE) {
      throw new ZipFormatError(`unsupported compression method ${method}`);
    }
    totalBytes += uncompressedSize;
    if (uncompressedSize > limits.maxEntryBytes) throw new ZipFormatError('entry too large');
    if (totalBytes > limits.maxTotalBytes) throw new ZipFormatError('archive too large');
    const name = new TextDecoder('utf-8', { fatal: false }).decode(
      central.subarray(cursor + 46, cursor + 46 + nameLen)
    );
    if (name.includes('..') || name.startsWith('/')) {
      throw new ZipFormatError(`unsafe entry name: ${name}`);
    }
    entries.push({ name, method, crc, compressedSize, uncompressedSize, localHeaderOffset });
    cursor += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

async function readExact(
  source: ByteSource,
  position: number,
  length: number
): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  let got = 0;
  while (got < length) {
    const chunk = await source.read(position + got, Math.min(length - got, 1 << 20));
    if (chunk.length === 0) throw new ZipFormatError('unexpected end of archive');
    parts.push(chunk);
    got += chunk.length;
  }
  return concat(parts);
}

async function inflateExact(compressed: Uint8Array, expectedSize: number): Promise<Uint8Array> {
  const dec = new DecompressionStream('deflate-raw');
  const writer = dec.writable.getWriter();
  const reader = dec.readable.getReader();
  const pump = writer.write(compressed as unknown as BufferSource).then(() => writer.close());
  pump.catch(() => {
    // The read loop surfaces failures.
  });
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.length;
      if (total > expectedSize + 1) {
        throw new ZipFormatError('inflated entry larger than declared');
      }
      chunks.push(value);
    }
  }
  await pump;
  await reader.cancel().catch(() => {});
  if (total !== expectedSize) throw new ZipFormatError('inflated size mismatch');
  return concat(chunks);
}

/**
 * Iterate every entry with CRC + size verification (M04.9: validate before
 * publishing an imported project).
 */
export async function* readZip(
  source: ByteSource,
  size: number,
  limits: ZipLimits
): AsyncGenerator<RawZipEntry> {
  const entries = await readCentralDirectory(source, size, limits);
  let totalBytes = 0;
  for (const entry of entries) {
    const data = await readZipEntry(source, entry);
    totalBytes += data.length;
    if (totalBytes > limits.maxTotalBytes) throw new ZipFormatError('archive too large');
    yield { name: entry.name, data, crc: entry.crc };
  }
}

/** Inflate only a requested entry; useful for metadata without reading book contents. */
export async function readZipEntry(source: ByteSource, entry: ZipEntryInfo): Promise<Uint8Array> {
  const local = await source.read(entry.localHeaderOffset, 30);
  if (local.length < 30) throw new ZipFormatError('truncated local header');
  const lview = new DataView(local.buffer, local.byteOffset, 30);
  if (lview.getUint32(0, true) !== LOCAL_SIG) {
    throw new ZipFormatError('bad local header signature');
  }
  const nameLen = lview.getUint16(26, true);
  const extraLen = lview.getUint16(28, true);
  const dataStart = entry.localHeaderOffset + 30 + nameLen + extraLen;
  const compressed = await readExact(source, dataStart, entry.compressedSize);

  let data: Uint8Array;
  if (entry.method === METHOD_DEFLATE) {
    data = await inflateExact(compressed, entry.uncompressedSize);
  } else {
    data = compressed;
    if (data.length !== entry.uncompressedSize) {
      throw new ZipFormatError('stored size mismatch');
    }
  }
  if (crc32(data) !== entry.crc) throw new ZipFormatError(`crc mismatch: ${entry.name}`);
  return data;
}

function concat(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const chunk of chunks) total += chunk.length;
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

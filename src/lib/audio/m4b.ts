/**
 * Nero chapter list for M4B files (M11.7).
 *
 * The encoder writes `moov` last (`fastStart: false`). Chapters are added to
 * just that sealed tail, before the file is closed: `moov/udta/chpl` in the
 * exact layout FFmpeg's movenc writes (version 1, reserved u32, count, then u64
 * start in 100 ns units plus u8 length + title). Every offset into `mdat` stays
 * valid and only the tail is ever in memory. Unit-tested against that layout.
 */
export const M4B_MAX_CHAPTERS = 255;
const MAX_TITLE_BYTES = 255;

export interface M4bChapter {
  /** Chapter start in 100 ns units (MP4/chpl convention). */
  start100ns: number;
  title: string;
}

function titleBytes(title: string): Uint8Array {
  const encoded = new TextEncoder().encode(title);
  if (encoded.length <= MAX_TITLE_BYTES) return encoded;
  let end = MAX_TITLE_BYTES;
  // slice(0, end) covers [0, end): back out of any continuation bytes and
  // their lead byte so the result never ends mid-character.
  while (end > 0 && (encoded[end - 1] & 0xc0) === 0x80) end -= 1;
  if (end > 0 && (encoded[end - 1] & 0xc0) === 0xc0) end -= 1;
  return encoded.slice(0, end);
}

/** Build a `chpl` box byte-identical to ffmpeg's mov_write_chpl_tag. */
export function buildChplBox(chapters: readonly M4bChapter[]): Uint8Array {
  const entries: { start: number; title: Uint8Array }[] = [];
  let lastStart = -1;
  for (const chapter of chapters) {
    if (chapter.start100ns === lastStart) continue; // same-frame duplicates confuse players
    lastStart = chapter.start100ns;
    entries.push({ start: chapter.start100ns, title: titleBytes(chapter.title) });
    if (entries.length >= M4B_MAX_CHAPTERS) break;
  }
  const payloadLength =
    4 /* version+flags */ +
    4 /* reserved */ +
    1 /* count */ +
    entries.reduce((sum, entry) => sum + 8 + 1 + entry.title.length, 0);
  const box = new Uint8Array(8 + payloadLength);
  const view = new DataView(box.buffer);
  view.setUint32(0, box.length);
  box.set([0x63, 0x68, 0x70, 0x6c], 4); // 'chpl'
  view.setUint32(8, 0x01000000); // version 1 + flags 0 (ffmpeg layout)
  view.setUint32(12, 0); // reserved
  box[16] = entries.length;
  let offset = 17;
  for (const entry of entries) {
    view.setBigUint64(offset, BigInt(entry.start));
    offset += 8;
    box[offset] = entry.title.length;
    offset += 1;
    box.set(entry.title, offset);
    offset += entry.title.length;
  }
  return box;
}

function readBoxHeader(
  bytes: Uint8Array,
  offset: number
): { type: string; size: number; headerSize: number } | null {
  if (offset < 0 || offset + 8 > bytes.length) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let size = view.getUint32(offset);
  const type = String.fromCharCode(
    bytes[offset + 4],
    bytes[offset + 5],
    bytes[offset + 6],
    bytes[offset + 7]
  );
  let headerSize = 8;
  if (size === 1) {
    if (offset + 16 > bytes.length) return null;
    size = Number(view.getBigUint64(offset + 8));
    headerSize = 16;
  } else if (size === 0) {
    size = bytes.length - offset;
  }
  if (size < headerSize) return null;
  return { type, size, headerSize };
}

/**
 * Locate the moov box inside the sealed tail (everything written during
 * `finalize()`, possibly preceded by straggler mdat bytes). With
 * `fastStart: false` moov is the last top-level box, so the first `moov`
 * type whose declared size exactly matches the bytes to the end is it.
 */
export function locateMoovTail(sealed: Uint8Array): { offset: number; size: number } {
  for (let i = 4; i + 8 <= sealed.length; i += 1) {
    if (
      sealed[i] !== 0x6d ||
      sealed[i + 1] !== 0x6f ||
      sealed[i + 2] !== 0x6f ||
      sealed[i + 3] !== 0x76
    ) {
      continue;
    }
    const view = new DataView(sealed.buffer, sealed.byteOffset, sealed.byteLength);
    const size = view.getUint32(i - 4);
    if (size === sealed.length - (i - 4) && size >= 16) {
      return { offset: i - 4, size };
    }
  }
  throw new Error('No moov box found at the end of the M4B file.');
}

/** Insert `chpl` into an `moov` payload: extend an existing `udta` or append a new one. */
export function insertChapterBox(moov: Uint8Array, chpl: Uint8Array): Uint8Array {
  const children: { type: string; start: number; size: number }[] = [];
  let offset = 8;
  while (offset < moov.length) {
    const parsed = readBoxHeader(moov, offset);
    if (parsed === null || parsed.size < 8 || offset + parsed.size > moov.length) {
      throw new Error(`Corrupt moov child box at offset ${offset}.`);
    }
    children.push({ type: parsed.type, start: offset, size: parsed.size });
    offset += parsed.size;
  }
  const udta = children.find((child) => child.type === 'udta');
  const newMoovLength = moov.length + chpl.length + (udta === undefined ? 8 : 0);
  if (newMoovLength >= 0xffffffff) {
    throw new Error('moov would exceed the 32-bit box size limit.');
  }

  const out = new Uint8Array(newMoovLength);
  out.set(moov);
  const view = new DataView(out.buffer);
  if (udta !== undefined) {
    out.set(chpl, moov.length);
    const udtaSize = udta.size + chpl.length;
    if (udtaSize >= 0xffffffff) throw new Error('udta would exceed the 32-bit box size limit.');
    view.setUint32(udta.start, udtaSize);
  } else {
    // Convention: udta sits after the other moov children.
    const udtaStart = moov.length;
    view.setUint32(udtaStart, chpl.length + 8);
    out.set([0x75, 0x64, 0x74, 0x61], udtaStart + 4); // 'udta'
    out.set(chpl, udtaStart + 8);
  }
  view.setUint32(0, newMoovLength);
  return out;
}

/**
 * Rebuild the sealed tail with chapters inserted. Returns the bytes to
 * write back at `sealedStart` and the resulting file size. moov must be
 * the last box — with `fastStart: false` it is; anything after moov
 * would be moved by the growth and is rejected via locateMoovTail's
 * exact-size match.
 */
export function buildPatchedSealed(options: {
  sealed: Uint8Array;
  sealedStart: number;
  fileSize: number;
  chapters: readonly M4bChapter[];
}): { bytes: Uint8Array; fileSize: number } {
  if (options.chapters.length === 0) {
    return { bytes: options.sealed, fileSize: options.fileSize };
  }
  const moov = locateMoovTail(options.sealed);
  const newMoov = insertChapterBox(
    options.sealed.subarray(moov.offset, moov.offset + moov.size),
    buildChplBox(options.chapters)
  );
  const bytes = new Uint8Array(moov.offset + newMoov.length);
  bytes.set(options.sealed.subarray(0, moov.offset));
  bytes.set(newMoov, moov.offset);
  return { bytes, fileSize: options.sealedStart + bytes.length };
}

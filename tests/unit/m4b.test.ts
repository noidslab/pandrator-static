import { describe, expect, it } from 'vitest';
import {
  M4B_MAX_CHAPTERS,
  buildChplBox,
  buildPatchedSealed,
  insertChapterBox,
  locateMoovTail,
  type M4bChapter
} from '../../src/lib/audio/m4b';

function box(type: string, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + payload.length);
  new DataView(out.buffer).setUint32(0, out.length);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
  out.set(payload, 8);
  return out;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function ascii(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/** moov with one mvhd child (payload zeros are irrelevant to the surgery). */
function moovFixture(withUdta: boolean): Uint8Array {
  const mvhd = box('mvhd', new Uint8Array(24));
  if (withUdta) {
    const udta = box('udta', box('meta', new Uint8Array(4)));
    return box('moov', concat(mvhd, udta));
  }
  return box('moov', mvhd);
}

describe('buildChplBox matches ffmpeg mov_write_chpl_tag (M11.7)', () => {
  it('writes the exact layout for one chapter', () => {
    const boxBytes = buildChplBox([{ start100ns: 0, title: 'Intro' }]);
    const expected = concat(
      Uint8Array.from([
        0x00,
        0x00,
        0x00,
        0x1f, // size = 31
        0x63,
        0x68,
        0x70,
        0x6c, // 'chpl'
        0x01,
        0x00,
        0x00,
        0x00, // version 1 + flags
        0x00,
        0x00,
        0x00,
        0x00, // reserved
        0x01, // count
        0x00,
        0x00,
        0x00,
        0x00,
        0x00,
        0x00,
        0x00,
        0x00, // start 0 (u64 BE)
        0x05, // title length
        ...ascii('Intro')
      ])
    );
    expect(boxBytes).toEqual(expected);
  });

  it('encodes start times as u64 BE in 100 ns units', () => {
    const boxBytes = buildChplBox([{ start100ns: 9_000_000_000, title: 'Two' }]);
    const view = new DataView(boxBytes.buffer, boxBytes.byteOffset, boxBytes.byteLength);
    expect(view.getBigUint64(17)).toBe(9_000_000_000n);
    expect(boxBytes[25]).toBe(3);
    expect(new TextDecoder().decode(boxBytes.slice(26))).toBe('Two');
  });

  it('dedupes same-frame chapters, caps at 255, and truncates long titles safely', () => {
    const chapters: M4bChapter[] = [
      { start100ns: 0, title: 'A' },
      { start100ns: 0, title: 'dup' },
      { start100ns: 1000, title: 'ü'.repeat(200) }
    ];
    for (let i = chapters.length; i < M4B_MAX_CHAPTERS + 50; i += 1) {
      chapters.push({ start100ns: i * 1000, title: `Chapter ${i}` });
    }
    const boxBytes = buildChplBox(chapters);
    const view = new DataView(boxBytes.buffer, boxBytes.byteOffset, boxBytes.byteLength);
    expect(view.getUint32(0)).toBe(boxBytes.length);
    expect(boxBytes[16]).toBe(M4B_MAX_CHAPTERS); // count byte, deduped + capped

    // entry 1 = 'A' (10 bytes), so entry 2 starts at 27: u64 [27..34], len @35.
    expect(boxBytes[35]).toBe(254); // truncated: 127 × 'ü' = 254 bytes
    const secondTitle = boxBytes.slice(36, 36 + boxBytes[35]);
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(secondTitle);
    expect(decoded).toBe('ü'.repeat(127)); // never a broken character
  });
});

describe('locateMoovTail finds the last top-level box (M11.7)', () => {
  const moov = moovFixture(false);

  it('finds moov in a clean tail', () => {
    expect(locateMoovTail(moov)).toEqual({ offset: 0, size: moov.length });
  });

  it('finds moov after a straggler mdat chunk prefix', () => {
    const straggler = box('mdat', ascii('STRAGGLER-CHUNK'));
    const sealed = concat(straggler, moov);
    expect(locateMoovTail(sealed)).toEqual({ offset: straggler.length, size: moov.length });
  });

  it('ignores a false "moov" match whose size does not reach the end', () => {
    const decoy = ascii('xxmoovxx'); // 'moov' at a plausible header type spot
    const sealed = concat(decoy, moov);
    expect(locateMoovTail(sealed).offset).toBe(decoy.length);
  });

  it('rejects a tail without moov', () => {
    expect(() => locateMoovTail(ascii('no moov here at all'))).toThrow(/moov/);
  });
});

describe('insertChapterBox rebuilds udta/moov sizes (M11.7)', () => {
  const chpl = buildChplBox([{ start100ns: 0, title: 'One' }]);

  it('creates moov/udta when absent and keeps mvhd intact', () => {
    const moov = moovFixture(false);
    const out = insertChapterBox(moov, chpl);
    const view = new DataView(out.buffer);
    expect(view.getUint32(0)).toBe(out.length);
    expect(out.length).toBe(moov.length + chpl.length + 8);
    // mvhd child still first and byte-identical
    expect(out.slice(8, 8 + 32)).toEqual(moov.slice(8, 8 + 32));
    // trailing udta wraps chpl
    const udtaStart = out.length - (chpl.length + 8);
    expect(String.fromCharCode(...out.slice(udtaStart + 4, udtaStart + 8))).toBe('udta');
    expect(view.getUint32(udtaStart)).toBe(chpl.length + 8);
    expect(out.slice(udtaStart + 8)).toEqual(chpl);
  });

  it('appends chpl into an existing udta and grows both sizes', () => {
    const moov = moovFixture(true);
    const udtaStart = moov.length - 20; // udta(8) + meta(12)
    const out = insertChapterBox(moov, chpl);
    const view = new DataView(out.buffer);
    expect(view.getUint32(0)).toBe(out.length);
    expect(out.length).toBe(moov.length + chpl.length);
    expect(out.slice(out.length - chpl.length)).toEqual(chpl);
    expect(view.getUint32(udtaStart)).toBe(20 + chpl.length);
    expect(udtaStart + 20 + chpl.length).toBe(out.length);
    // original udta content (meta) preserved right after the udta header
    expect(out.slice(udtaStart + 8, udtaStart + 20)).toEqual(
      moov.slice(udtaStart + 8, udtaStart + 20)
    );
  });

  it('rejects a corrupt moov payload', () => {
    expect(() =>
      insertChapterBox(Uint8Array.from([0, 0, 0, 20, 109, 111, 111, 118, 0]), chpl)
    ).toThrow(/Corrupt/);
  });
});

describe('buildPatchedSealed rewrites only the sealed tail (M11.7)', () => {
  const chapters: M4bChapter[] = [
    { start100ns: 0, title: 'Chapter One' },
    { start100ns: 5_000_000_000, title: 'Chapter Two' }
  ];

  it('inserts chapters, keeps the prefix byte-identical, and grows the file', () => {
    const straggler = box('mdat', ascii('AUDIO-STRAGGLER'));
    const moov = moovFixture(true);
    const sealed = concat(straggler, moov);
    const sealedStart = 1024;
    const fileSize = sealedStart + sealed.length;
    const patched = buildPatchedSealed({ sealed, sealedStart, fileSize, chapters });

    const expectedChpl = buildChplBox(chapters);
    expect(patched.fileSize).toBe(fileSize + expectedChpl.length);
    expect(patched.bytes.length).toBe(sealed.length + expectedChpl.length);
    // prefix (straggler + mvhd/udta up to the insert point) untouched
    expect(patched.bytes.slice(0, straggler.length)).toEqual(straggler);
    // moov still last and now contains chpl
    const located = locateMoovTail(patched.bytes);
    expect(located.size).toBe(moov.length + expectedChpl.length);
    expect(patched.bytes.slice(patched.bytes.length - expectedChpl.length)).toEqual(expectedChpl);
    // stco safety: everything before moov byte-identical
    expect(patched.bytes.slice(0, straggler.length)).toEqual(sealed.slice(0, straggler.length));
  });

  it('passes through unchanged when there are no chapters', () => {
    const sealed = moovFixture(true);
    const patched = buildPatchedSealed({
      sealed,
      sealedStart: 0,
      fileSize: sealed.length,
      chapters: []
    });
    expect(patched.bytes).toBe(sealed);
    expect(patched.fileSize).toBe(sealed.length);
  });

  it('rejects a tail where moov is not last (growth would move offsets)', () => {
    const moov = moovFixture(false);
    const trailing = box('free', ascii('tail'));
    expect(() =>
      buildPatchedSealed({
        sealed: concat(moov, trailing),
        sealedStart: 0,
        fileSize: moov.length + trailing.length,
        chapters
      })
    ).toThrow(/moov/);
  });
});

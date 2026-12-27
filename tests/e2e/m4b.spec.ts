import { expect, test } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { pasteBook, saveAs } from './screens';

const PASTED_BOOK = `[[Chapter]]Alpha Station

The supply ship arrived on the ninth morning, nose-first into the crane wind. Mara signed for the crates without looking up because the numbers on the manifest had already told her what the seals would confirm.

By noon the antenna array was turning again, three degrees wider than the log allowed, and nobody in the control room admitted to having touched the limit switches.

[[Chapter]]Second Light

Winter came in like a held breath. The second lamp lit only when the first one failed, which was exactly how the old keeper had wired it, and exactly why the new crew kept a candle in the drawer.`;

function findTopLevelBox(bytes: Buffer, wanted: string): { offset: number; size: number } | null {
  let offset = 0;
  while (offset + 8 <= bytes.length) {
    const size = bytes.readUInt32BE(offset);
    const type = bytes.subarray(offset + 4, offset + 8).toString('latin1');
    if (size < 8 || offset + size > bytes.length) return null;
    if (type === wanted) return { offset, size };
    offset += size;
  }
  return null;
}

test('M11.8: pasted book exports as M4B with Nero (chpl) chapters', async ({ page }) => {
  test.setTimeout(600_000);

  await page.goto('/');
  await pasteBook(page, PASTED_BOOK);

  // Author credit and cover art (M11.7).
  await page.getByRole('button', { name: 'Edit book details', exact: true }).click();
  await page.getByTestId('book-author').fill('Ada Narrator');
  await page.locator('.book-details input[type=file]').setInputFiles({
    name: 'cover.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64'
    )
  });
  await page.getByRole('button', { name: 'Save book details' }).click();
  await expect(page.getByText('Book details saved.')).toBeVisible();

  // M4B is what Save offers first; it records the book on the way.
  await expect(page.getByLabel('Format')).toHaveValue('m4b');
  const { name, bytes } = await saveAs(page, 'm4b');
  expect(name).toMatch(/\.m4b$/);
  expect(bytes.length).toBeGreaterThan(64);
  // Keep a copy for offline cross-checking (mutagen/chpl readers).
  writeFileSync(path.join('test-results', 'm4b-e2e-sample.m4b'), bytes);

  // Container structure: ftyp first, moov last (fastStart:false).
  expect(bytes.subarray(4, 8).toString('latin1')).toBe('ftyp');
  const moov = findTopLevelBox(bytes, 'moov');
  expect(moov).not.toBeNull();
  const moovBuf = bytes.subarray(moov!.offset, moov!.offset + moov!.size);
  // moov must be the final top-level box (chapter patching relies on it).
  expect(moov!.offset + moov!.size).toBe(bytes.length);

  // Nero chapters: chpl inside moov/udta, ffmpeg layout, both titles present.
  const chplType = moovBuf.indexOf('chpl');
  expect(chplType).toBeGreaterThan(0);
  const chpl = chplType - 4;
  expect(moovBuf.readUInt32BE(chpl + 8)).toBe(0x01000000); // version 1 + flags
  expect(moovBuf.readUInt32BE(chpl + 12)).toBe(0); // reserved
  const count = moovBuf[chpl + 16];
  expect(count).toBe(2);
  const titles: string[] = [];
  const starts: bigint[] = [];
  let cursor = chpl + 17;
  for (let i = 0; i < count; i += 1) {
    starts.push(moovBuf.readBigUInt64BE(cursor));
    cursor += 8;
    const length = moovBuf[cursor];
    cursor += 1;
    titles.push(moovBuf.subarray(cursor, cursor + length).toString('utf8'));
    cursor += length;
  }
  expect(titles).toEqual(['Alpha Station', 'Second Light']);
  expect(starts[0]).toBe(0n);
  expect(starts[1]).toBeGreaterThan(0n);

  // Author credit and cover art embedded as ilst atoms (M11.7).
  expect(bytes.includes(Buffer.from('covr'))).toBe(true); // cover atom
  expect(bytes.includes(Buffer.from([0xa9, 0x41, 0x52, 0x54]))).toBe(true); // ©ART
});

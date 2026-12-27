import { expect, test } from '@playwright/test';
import { parseWav } from '../../src/lib/audio/wav';
import { pasteBook, recordingState, saveAs } from './screens';

const PASTED_BOOK = `[[Chapter]]The Harbour

The boats came in early that morning, and nobody on the wall said a word.

[[Chapter]]The Letter

She read it twice, folded it, and put it back in the drawer.`;

test('a book spoken by Supertonic can change to Kokoro and still be saved', async ({ page }) => {
  test.setTimeout(300_000);
  await page.goto('/');
  await pasteBook(page, PASTED_BOOK);

  const voice = page.getByRole('combobox', { name: 'Voice' });
  await expect(voice).toHaveValue('af_heart');
  await expect(voice.locator('optgroup')).toHaveCount(3);
  await expect(page.getByTestId('supertonic-licence')).toHaveCount(0);

  const saveWith = async (id: string, engine: RegExp): Promise<ReturnType<typeof parseWav>> => {
    await voice.selectOption(id);
    await expect(recordingState(page, 'empty')).toBeVisible();
    // Nothing is recorded yet: Save does that first.
    const { bytes } = await saveAs(page, 'wav');
    await expect(page.getByTestId('recording-engine')).toContainText(engine);
    return parseWav(new Uint8Array(bytes).buffer);
  };

  const first = await saveWith('st_m1', /wasm\/fp32 · st_m1/);
  const licence = page.getByTestId('supertonic-licence').getByRole('link');
  const text = await page.request.get(
    new URL((await licence.getAttribute('href'))!, page.url()).href
  );
  expect(await text.text()).toContain('Attachment A');
  expect(first.sampleRate).toBe(24_000);
  expect(first.durationSeconds).toBeGreaterThan(5);

  // The setting survives a reload, and audio of both engines can coexist.
  await page.reload();
  await expect(voice).toHaveValue('st_m1');
  await expect(recordingState(page, 'complete')).toBeVisible();
  const second = await saveWith('af_heart', /wasm\/q8 · af_heart/);
  expect(second.sampleRate).toBe(24_000);
  expect(second.durationSeconds).not.toBe(first.durationSeconds);
});

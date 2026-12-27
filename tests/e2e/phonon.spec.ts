import { expect, test } from '@playwright/test';
import { parseWav } from '../../src/lib/audio/wav';
import { pasteBook, recordingState, saveAs } from './screens';

test('a book can be spoken by Phonon, with files of this site only', async ({ page }) => {
  test.setTimeout(240_000);
  const elsewhere: string[] = [];
  page.context().on('request', (request) => {
    const url = new URL(request.url());
    if (
      url.protocol.startsWith('http') &&
      url.hostname !== '127.0.0.1' &&
      url.hostname !== 'localhost'
    )
      elsewhere.push(request.url());
  });
  await page.goto('/');
  await pasteBook(page, 'The boats came in early that morning, and nobody said a word.');

  const speed = page.getByRole('spinbutton', { name: 'Speed' });
  await speed.fill('2');
  await speed.blur();
  await page.getByRole('combobox', { name: 'Voice' }).selectOption('ph_hugh');
  // Phonon cannot speak that fast, and the field says so.
  await expect(speed).toHaveValue('1.4');
  await expect(recordingState(page, 'empty')).toBeVisible();

  const { bytes } = await saveAs(page, 'wav');
  await expect(page.getByTestId('recording-engine')).toContainText('wasm/q8 · ph_hugh');
  // Hidden until Advanced is opened. The CPU has no GPU clock to split speaking by.
  await expect(page.getByTestId('time-spent')).toContainText(/Speaking \d+%/);
  const wav = parseWav(new Uint8Array(bytes).buffer);
  expect(wav.sampleRate).toBe(24_000);
  expect(wav.durationSeconds).toBeGreaterThan(1.5);
  expect(wav.durationSeconds).toBeLessThan(8);
  expect(elsewhere).toEqual([]);
});

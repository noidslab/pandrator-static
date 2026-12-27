import { expect, test } from '@playwright/test';
import { convert, pasteBook, readStore, recordingState } from './screens';

const BOOK = `[[Chapter]]The Harbour

The boats came in early.

[[Chapter]]The Letter

She read it twice.

[[Chapter]]The Drawer

Then she put it away.`;

test('Play follows the converting, and goes on through every chapter', async ({ page }) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => {
    const scope = window as unknown as { awake: number };
    scope.awake = 0;
    const lock = { released: false, addEventListener: () => {}, release: async () => {} };
    Object.defineProperty(navigator, 'wakeLock', {
      value: {
        request: async () => {
          scope.awake++;
          return { ...lock, release: async () => void scope.awake-- };
        }
      }
    });
  });
  const awake = () => page.evaluate(() => (window as unknown as { awake: number }).awake);
  await page.goto('/');
  await pasteBook(page, BOOK);
  await page.getByRole('combobox', { name: 'Voice' }).selectOption('st_f1');
  await expect(recordingState(page, 'empty')).toBeVisible();
  // Playing and converting are separate: without audio there is nothing to play.
  await expect(page.getByTestId('play')).toBeDisabled();
  await convert(page);
  await expect(recordingState(page, 'recording')).toBeVisible();
  await expect(page.getByTestId('play')).toContainText('Play');
  await page.getByTestId('play').click();
  await expect(page.getByTestId('play')).toContainText('Pause');
  await expect.poll(awake).toBe(1);

  await expect(page.getByTestId('place')).toContainText('The Letter', { timeout: 60_000 });
  await expect(page.getByTestId('place')).toContainText('The Drawer', { timeout: 30_000 });
  await expect(recordingState(page, 'complete')).toBeVisible();
  // At the end of the book it stops by itself, and the computer may sleep again.
  await expect(page.getByTestId('play')).toContainText('Play', { timeout: 30_000 });
  await expect.poll(awake).toBe(0);

  // Another voice needs converting first; nothing starts by itself.
  await page.getByRole('button', { name: 'Play The Letter' }).click();
  await expect(page.getByTestId('place')).toContainText('The Letter');
  await page.getByRole('combobox', { name: 'Voice' }).selectOption('st_m1');
  await expect(recordingState(page, 'empty')).toBeVisible();
  await expect(page.getByTestId('play')).toBeDisabled();
  await convert(page);
  await page.getByTestId('play').click();
  await expect(page.getByTestId('place')).toContainText('The Drawer', { timeout: 60_000 });
  await expect(recordingState(page, 'complete')).toBeVisible({ timeout: 30_000 });
  expect(await readStore(page, 'takes')).toHaveLength(6);

  // The first voice was kept, so going back to it needs no recording.
  await page.getByRole('combobox', { name: 'Voice' }).selectOption('st_f1');
  await expect(recordingState(page, 'complete')).toBeVisible();
  expect(await readStore(page, 'takes')).toHaveLength(6);

  // The place in the book survives a reload.
  const place = await page.getByTestId('place').textContent();
  await page.reload();
  await expect(page.getByTestId('place')).toHaveText(place as string);
});

test('a passage can be recorded again, with a voice that varies', async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto('/');
  await pasteBook(page, BOOK);
  const again = page.getByRole('button', { name: 'Convert again' });
  await page.getByRole('combobox', { name: 'Voice' }).selectOption('st_f1');
  await page.getByTestId('chapter-toggle').first().click();
  await expect(again).toHaveCount(0);
  const files: string[] = [];
  page.on('download', (download) => files.push(download.suggestedFilename()));
  await page.getByLabel('Format').selectOption('wav');
  await convert(page);
  await expect(page.getByTestId('save-when-done')).toBeVisible();
  await expect(recordingState(page, 'complete')).toBeVisible({ timeout: 60_000 });
  // The finished book downloads by itself, in the chosen format.
  await expect(page.getByTestId('notice')).toHaveText('Saved. Look in your downloads.');
  await expect.poll(() => files).toEqual([expect.stringMatching(/\.wav$/)]);
  await expect(page.getByTestId('save-when-done')).toHaveCount(0);
  const before = await readStore(page, 'takes');
  await again.click();
  await expect.poll(async () => (await readStore(page, 'takes')).length).toBe(before.length + 1);
  const added = (await readStore(page, 'takes')).find(
    (take) => !before.some(({ id }) => id === take.id)
  );
  await expect
    .poll(async () => (await readStore(page, 'selections')).map(({ takeId }) => takeId))
    .toContain(added?.id);
  await expect(again).toBeEnabled();
  await page.waitForTimeout(500);
  expect(files).toHaveLength(1); // One passage said again is no reason to download.

  // Kokoro would only say it the same way again.
  await page.getByRole('combobox', { name: 'Voice' }).selectOption('af_heart');
  await expect(again).toHaveCount(0);
});

test('pausing the recording also holds back a save that waits for it', async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto('/');
  await pasteBook(page, BOOK);
  await convert(page);
  await expect(recordingState(page, 'recording')).toBeVisible();
  await page.getByTestId('save').click();
  await expect(page.getByTestId('save-state')).toBeVisible();
  await page.getByTestId('convert-pause').click();
  await expect(page.getByTestId('notice')).toContainText('Not saved yet');
  await expect(page.getByTestId('save')).toBeVisible();
  await page.waitForTimeout(1_000);
  await expect(recordingState(page, 'recording')).toHaveCount(0);
  await expect(page.getByTestId('save-when-done')).toHaveCount(0);
  await expect(page.getByTestId('play')).toContainText('Play');
});

import { expect, test } from '@playwright/test';
import { convert, pasteBook, readStore, recordingState } from './screens';

const SMALL_BOOK = `[[Chapter]]Ownership Chapter

The night porter logged every arrival in a ledger, one line per guest, and never trusted a memory that was not written down.

By morning the ledger had answered three questions before anyone thought to ask them aloud.

[[Chapter]]Second Entry

A second clerk arrived at noon with his own ledger, and the two books disagreed until the porter reconciled them line by line, twice.`;

/**
 * G10 / M06.11 (second tab): while one tab records, another tab must see that
 * and must not be able to race it — the exclusive lock turns the newcomer away
 * before any record is changed (engine.ts `runGeneration`).
 */
test('G10: a second tab sees the recording and cannot race it', async ({ page }) => {
  test.setTimeout(600_000);
  await page.goto('/');
  await pasteBook(page, SMALL_BOOK);
  await convert(page);
  await expect(recordingState(page, 'recording')).toBeVisible();

  const tab2 = await page.context().newPage();
  await tab2.goto('/');
  await expect(recordingState(tab2, 'other-tab')).toBeVisible({ timeout: 30_000 });
  await expect(tab2.getByTestId('convert')).toHaveCount(0);
  await tab2.getByTestId('play').click();
  await expect(recordingState(tab2, 'other-tab')).toBeVisible();
  await expect(recordingState(page, 'recording')).toBeVisible();

  // The owner finishes untouched, and the second tab notices by itself.
  await expect(recordingState(page, 'complete')).toBeVisible({ timeout: 420_000 });
  await expect(recordingState(tab2, 'complete')).toBeVisible({ timeout: 30_000 });
  const takes = await readStore(page, 'takes');
  expect(new Set(takes.map(({ segmentId }) => segmentId)).size).toBe(takes.length);
  await tab2.close();
});

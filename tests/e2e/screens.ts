import { readFileSync } from 'node:fs';
import { expect, type Locator, type Page } from '@playwright/test';

/** Add a book as pasted text; it opens by itself. */
export async function pasteBook(page: Page, text: string): Promise<void> {
  await page.getByText('Paste text instead', { exact: true }).click();
  await page.getByTestId('import-paste').fill(text);
  await page.getByTestId('import-paste-button').click();
  await expect(page.getByTestId('play')).toBeVisible({ timeout: 180_000 });
}

/** Remove the open book, which leads back to the empty start page. */
export async function clearBook(page: Page): Promise<void> {
  await page.getByTestId('clear-book').click();
  await page.getByTestId('clear-confirm').click();
  await expect(page.getByRole('heading', { name: 'Add a book' })).toBeVisible();
}

/** Turn the open book into audio. */
export async function convert(page: Page): Promise<void> {
  await page.getByTestId('convert').click();
}

export function recordingState(page: Page, state: string): Locator {
  return page.locator(`[data-testid=recording-state][data-state=${state}]`);
}

/** Press Save, which records whatever is missing, and return the downloaded file. */
export async function saveAs(
  page: Page,
  format: 'm4b' | 'mp3' | 'm4a' | 'wav'
): Promise<{ name: string; bytes: Buffer }> {
  await page.getByLabel('Format').selectOption(format);
  const downloading = page.waitForEvent('download', { timeout: 480_000 });
  await page.getByTestId('save').click();
  const download = await downloading;
  await expect(page.getByTestId('notice')).toHaveText('Saved. Look in your downloads.');
  return { name: download.suggestedFilename(), bytes: readFileSync(await download.path()) };
}

/** Every record of one IndexedDB store. */
export function readStore(page: Page, store: string): Promise<Record<string, unknown>[]> {
  return page.evaluate(
    (name) =>
      new Promise<Record<string, unknown>[]>((resolve, reject) => {
        const open = indexedDB.open('pandrator');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const request = open.result.transaction(name).objectStore(name).getAll();
          request.onsuccess = () => {
            resolve(request.result);
            open.result.close();
          };
        };
      }),
    store
  );
}

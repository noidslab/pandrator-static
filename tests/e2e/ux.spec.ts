import { expect, test } from '@playwright/test';
import { clearBook, convert, pasteBook, readStore, recordingState } from './screens';

const BOOK = `[[Chapter]]The Harbour

The boats came in early.

[[Chapter]]The Letter

She read it twice.

[[Chapter]]The Drawer

Then she put it away.`;

test('one book at a time: it survives a refresh, and one button clears it', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('clear-book')).toHaveCount(0);
  await pasteBook(page, BOOK);
  await expect(page.getByTestId('import-file')).toHaveCount(0);
  await page.getByRole('button', { name: 'Next passage' }).click();
  await expect(page.getByTestId('place')).toContainText('The Letter');
  await page.reload();
  await expect(page.getByTestId('place')).toContainText('The Letter');

  // Another file does not replace the book unasked.
  const dropped = await page.evaluateHandle(() => {
    const data = new DataTransfer();
    data.items.add(new File(['text'], 'another.txt', { type: 'text/plain' }));
    return data;
  });
  await page.locator('main').dispatchEvent('drop', { dataTransfer: dropped });
  await expect(page.getByRole('dialog')).toContainText('another.txt');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('play')).toBeVisible();

  await clearBook(page);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Add a book' })).toBeVisible();
  for (const store of ['projects', 'sources', 'chapters', 'segments'])
    expect(await readStore(page, store)).toEqual([]);
});

test('books from earlier versions stay until they are opened or removed', async ({ page }) => {
  await page.goto('/');
  await pasteBook(page, BOOK);
  const [project] = await readStore(page, 'projects');
  await page.evaluate(
    (old) =>
      new Promise<void>((resolve) => {
        const open = indexedDB.open('pandrator');
        open.onsuccess = () => {
          const tx = open.result.transaction('projects', 'readwrite');
          tx.objectStore('projects').put(old);
          tx.oncomplete = () => resolve(open.result.close());
        };
      }),
    { ...project, id: 'older-book', title: 'An older book' }
  );
  await clearBook(page);
  const others = page.getByTestId('other-books');
  await expect(others).toContainText('An older book');
  await others.getByRole('button', { name: 'Open' }).click();
  await expect(page.getByTestId('book-display-title')).toHaveText('An older book');
  await clearBook(page);
  await expect(others).toHaveCount(0);
});

test('a refresh while recording goes on recording', async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto('/');
  await pasteBook(page, BOOK);
  await page.getByRole('combobox', { name: 'Voice' }).selectOption('st_f1');
  await convert(page);
  await expect
    .poll(async () => (await readStore(page, 'jobs')).map(({ state }) => state), {
      timeout: 60_000
    })
    .toEqual(['running']);
  const downloading = page.waitForEvent('download', { timeout: 60_000 });
  await page.reload();
  await expect(recordingState(page, 'complete')).toBeVisible({ timeout: 60_000 });
  expect(await readStore(page, 'takes')).toHaveLength(3);
  await downloading; // Also after a refresh, the finished book downloads by itself.
  await expect(page.getByTestId('notice')).toContainText('Saved');

  // The book was saved, so the question before clearing has nothing to warn about.
  await page.getByTestId('clear-book').click();
  await expect(page.getByRole('dialog')).toContainText('and its audio');
  await expect(page.getByTestId('clear-unsaved')).toHaveCount(0);
});

test('clearing in the middle of recording and saving stops both and leaves nothing', async ({
  page
}) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await pasteBook(page, BOOK);
  await page.getByRole('combobox', { name: 'Voice' }).selectOption('st_f1');
  await page.getByTestId('save').click();
  await expect(page.getByTestId('save-state')).toBeVisible();
  await expect
    .poll(async () => (await readStore(page, 'takes')).length, { timeout: 60_000 })
    .toBeGreaterThan(0);
  await clearBook(page);
  await pasteBook(page, 'The next book.');
  await expect(recordingState(page, 'empty')).toBeVisible();
  expect(await readStore(page, 'takes')).toEqual([]);
  expect(await readStore(page, 'projects')).toHaveLength(1);
  expect(errors).toEqual([]);
});

test('playback stops where the converted part ends, and says so', async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto('/');
  await pasteBook(page, BOOK);
  await page.getByRole('combobox', { name: 'Voice' }).selectOption('st_f1');
  await page.getByText('More ways to save', { exact: true }).click();
  await page.getByLabel('What to save').selectOption({ label: 'The Harbour' });
  await page.getByTestId('save').click(); // Converts this chapter only.
  await expect(page.getByTestId('notice')).toContainText('Saved', { timeout: 60_000 });
  await expect(recordingState(page, 'partial')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Play The Letter' })).toBeDisabled();
  await page.getByTestId('play').click();
  await expect(page.getByTestId('notice')).toContainText('converted up to here', {
    timeout: 30_000
  });
  await expect(recordingState(page, 'partial')).toBeVisible();
  await expect(page.getByTestId('play')).toBeDisabled();
  await expect(page.getByTestId('convert')).toHaveText('Continue converting');

  // Only a chapter was saved: clearing warns that the audio would be lost.
  await page.getByTestId('clear-book').click();
  await expect(page.getByTestId('clear-unsaved')).toBeVisible();
});

test('the start page works with the keyboard only (G17)', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('import-file').focus();
  await page.keyboard.press('Tab');
  const focused = () => page.evaluate(() => document.activeElement?.textContent?.trim());
  expect(await focused()).toBe('Paste text instead');
  expect(
    await page.evaluate(() => getComputedStyle(document.activeElement as Element).outlineStyle)
  ).toBe('solid');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('import-paste')).toBeVisible();
});

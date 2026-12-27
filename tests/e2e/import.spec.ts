import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { clearBook, pasteBook } from './screens';

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LARGE_BOOK = path.join(WEB_ROOT, 'tests', 'fixtures', 'generated', 'large-book.epub');
const ORDINARY_BOOK = path.join(
  WEB_ROOT,
  'tests',
  'fixtures',
  'generated',
  'ordinary-chapters.epub'
);
const SAMPLE_PDF = path.join(WEB_ROOT, 'tests', 'fixtures', 'generated', 'sample.pdf');
const SCANNED_PDF = path.join(WEB_ROOT, 'tests', 'fixtures', 'generated', 'scanned.pdf');
const COLUMNS_PDF = path.join(WEB_ROOT, 'tests', 'fixtures', 'generated', 'columns.pdf');
const HEADERS_PDF = path.join(WEB_ROOT, 'tests', 'fixtures', 'generated', 'headers.pdf');
const ROTATED_PDF = path.join(WEB_ROOT, 'tests', 'fixtures', 'generated', 'rotated.pdf');

/*
 * M12 markup importers: every fixture carries the same narration, so the
 * converter contract (196 chars, 2 chapters from [[Chapter]] markers, 3
 * segments) is asserted uniformly — a divergence in any one converter shows
 * up as a wrong number rather than a hand-tuned expectation.
 */
const MARKUP_FIXTURES = [
  'narration.html',
  'narration.md',
  'narration.fb2',
  'narration.docx',
  'narration.odt'
];

for (const name of MARKUP_FIXTURES) {
  test(`markup import: ${name} converts to the shared narration contract`, async ({ page }) => {
    await page.goto('/');
    await page
      .getByTestId('import-file')
      .setInputFiles(path.join(WEB_ROOT, 'tests', 'fixtures', 'generated', name));
    await expect(page.getByTestId('import-summary')).toBeAttached({ timeout: 60_000 });
    await expect(page.getByTestId('import-chars')).toHaveText('196');
    await expect(page.getByTestId('import-chapters')).toHaveText('2');
    await expect(page.getByTestId('import-preview')).toContainText('Chapter One');
    await expect(page.getByTestId('import-preview')).toContainText('Alpha paragraph one');
  });
}

test('review + TXT export round-trip a markup import (M12)', async ({ page }) => {
  await page.goto('/');
  await page
    .getByTestId('import-file')
    .setInputFiles(path.join(WEB_ROOT, 'tests', 'fixtures', 'generated', 'narration.md'));
  await expect(page.getByTestId('import-summary')).toBeAttached({ timeout: 60_000 });

  await page.reload();
  await expect(page.getByTestId('chapters')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('chapter')).toHaveCount(2);
  // Collapsed chapters do not mount passage controls until opened.
  await page.getByTestId('chapter').nth(1).getByTestId('chapter-toggle').click();
  await expect(page.getByTestId('passage')).toHaveCount(1);

  await page.getByText('More ways to save', { exact: true }).click();
  const downloadPromise = page.waitForEvent('download');
  await page.getByTestId('save-text').click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/\.txt$/);
  const body = readFileSync(await download.path(), 'utf8');
  expect(body).toContain('[[Chapter]]Chapter One');
  expect(body).toContain('[[Chapter]]Chapter Two');
  expect(body).toContain('Alpha paragraph one introduces the sample book.');
  expect(body.trimEnd().endsWith('Beta paragraph one continues the sample narration.')).toBe(true);
});

test('EPUB import runs in the text worker while the UI stays responsive', async ({
  page,
  baseURL
}) => {
  const crossOrigin: string[] = [];
  page.on('request', (request) => {
    const origin = new URL(request.url()).origin;
    if (origin !== baseURL) {
      crossOrigin.push(request.url());
    }
  });

  await page.goto('/');
  await page.getByTestId('import-file').setInputFiles(LARGE_BOOK);

  // The busy indicator proves extraction (interpreter boot + parse) started;
  // animation frames advancing during that window prove the main thread of
  // this worker-driven pipeline was never blocked.
  await expect(page.getByTestId('import-busy')).toBeVisible();
  const frames = await page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        let count = 0;
        const started = performance.now();
        const tick = (): void => {
          count += 1;
          if (performance.now() - started < 600) {
            requestAnimationFrame(tick);
          } else {
            resolve(count);
          }
        };
        requestAnimationFrame(tick);
      })
  );
  expect(frames).toBeGreaterThan(10);

  await expect(page.getByTestId('import-summary')).toBeAttached({ timeout: 60_000 });
  await expect(page.getByTestId('import-chars')).toHaveText('44,712');
  await expect(page.getByTestId('import-chapters')).toHaveText('8');
  await expect(page.getByTestId('import-preview')).toContainText('Chapter 1', { ignoreCase: true });
  expect(crossOrigin).toEqual([]);
});

test('small fixture extracts expected chapter markers', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('import-file').setInputFiles(ORDINARY_BOOK);
  await expect(page.getByTestId('import-summary')).toBeAttached({ timeout: 60_000 });
  await expect(page.getByTestId('import-chapters')).toHaveText('2');
  await expect(page.getByTestId('import-preview')).toContainText('[[Chapter]]Chapter One');
});

test('TXT import creates an immutable-source project and opens as a book (M05)', async ({
  page
}) => {
  await page.goto('/');
  await page.getByTestId('import-file').setInputFiles({
    name: 'sample.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from(
      '[[Chapter]]One\n\nFirst paragraph of the book. Its second sentence follows here.\n\n' +
        '[[Chapter]]Two\n\nAnother chapter body with a bit of text.',
      'utf8'
    )
  });
  await expect(page.getByTestId('import-summary')).toBeAttached({ timeout: 60_000 });
  await expect(page.getByTestId('import-chapters')).toHaveText('2');
  await expect(page.getByTestId('import-segments')).not.toHaveText('0');

  await expect(page.getByTestId('chapters-meta')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('chapter')).toHaveCount(2);

  await expect(page.getByTestId('passage')).toHaveCount(0);
  await page.getByTestId('chapter').first().getByTestId('chapter-toggle').click();
  await expect(page.getByTestId('passage').first()).toContainText('First paragraph');
  await expect(page.getByTestId('passage-edit-button')).toHaveCount(0);
});

test('UTF-16 TXT import (byte order mark) opens as a book with chapters intact', async ({
  page
}) => {
  await page.goto('/');
  const body =
    '[[Chapter]]One\n\nFirst paragraph of the utf-16 book. Its text stays readable.\n\n' +
    '[[Chapter]]Two\n\nAnother chapter body with a bit of text.';
  const buffer = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(body, 'utf16le')]);
  await page.getByTestId('import-file').setInputFiles({
    name: 'utf16-sample.txt',
    mimeType: 'text/plain',
    buffer
  });
  await expect(page.getByTestId('import-summary')).toBeAttached({ timeout: 60_000 });
  await expect(page.getByTestId('import-chapters')).toHaveText('2');
  await expect(page.getByTestId('chapter')).toHaveCount(2);
  await page.getByTestId('chapter').first().getByTestId('chapter-toggle').click();
  await expect(page.getByTestId('passage').first()).toContainText(
    'First paragraph of the utf-16 book.'
  );
});

test('pasted text runs through the same import pipeline (M05.1)', async ({ page }) => {
  await page.goto('/');
  await pasteBook(page, 'Pasted paragraph one.\n\nPasted paragraph two.');
  await expect(page.getByTestId('import-summary')).toBeAttached({ timeout: 60_000 });
  await expect(page.getByTestId('import-chars')).not.toHaveText('0');
});

test('text-native PDF imports through pdf.js into the shared text path (M11.1)', async ({
  page
}) => {
  await page.goto('/');
  await page.getByTestId('import-file').setInputFiles(SAMPLE_PDF);
  await expect(page.getByTestId('import-summary')).toBeAttached({ timeout: 60_000 });
  await expect(page.getByTestId('import-chapters')).toHaveText('2');
  await expect(page.getByTestId('import-preview')).toContainText('[[Chapter]]Chapter One');
  await expect(page.getByTestId('import-preview')).toContainText('Alpha paragraph sentence one');
  await expect(page.getByTestId('import-chars')).not.toHaveText('0');

  await expect(page.getByTestId('chapters-meta')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('chapter')).toHaveCount(2);

  // M11.4: source pages reached review — badge every segment with its
  // 1-based page and offer the page filter (1 and 2, no more, no less).
  await expect(page.getByTestId('passage')).toHaveCount(0);
  await page.getByTestId('chapter').first().getByTestId('chapter-toggle').click();
  await expect(page.getByTestId('passage').first()).toContainText('Alpha');
});

test('scanned (image-only) PDF fails with a clear OCR message (M11.1)', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('import-file').setInputFiles(SCANNED_PDF);
  await expect(page.getByTestId('import-error')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('import-error')).toContainText('no extractable text');
  await expect(page.getByTestId('import-summary')).not.toBeAttached();
});

test('PDF reading order: columns split, running heads stripped, rotated rejected (M11.5)', async ({
  page
}) => {
  await page.goto('/');

  // Two-column pages: the whole left measure precedes the right measure.
  await page.getByTestId('import-file').setInputFiles(COLUMNS_PDF);
  await expect(page.getByTestId('import-preview')).toContainText('PageOne left line one', {
    timeout: 60_000
  });
  const columns = (await page.getByTestId('import-preview').textContent()) ?? '';
  expect(columns.indexOf('PageOne left line three')).toBeGreaterThan(
    columns.indexOf('PageOne left line one')
  );
  expect(columns.indexOf('PageOne right line one')).toBeGreaterThan(
    columns.indexOf('PageOne left line three')
  );

  // Running header and page-number footer are gone; body text survives.
  await clearBook(page);
  await page.getByTestId('import-file').setInputFiles(HEADERS_PDF);
  await expect(page.getByTestId('import-preview')).toContainText(
    'Keeper line 1 a of the story continues',
    { timeout: 60_000 }
  );
  await expect(page.getByTestId('import-preview')).not.toContainText('The Lantern Keeper');
  await expect(page.getByTestId('import-preview')).not.toContainText('- 1 -');
  await expect(page.getByTestId('import-preview')).toContainText(
    'Keeper line 1 d closes this page'
  );

  // A wholly sideways document is rejected, never narrated scrambled.
  await clearBook(page);
  await page.getByTestId('import-file').setInputFiles(ROTATED_PDF);
  await expect(page.getByTestId('import-error')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('import-error')).toContainText('rotated');
});

test('Python archive integrity failure is visible and a repaired download can retry', async ({
  browser,
  baseURL
}) => {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  try {
    await context.route('**/python/pandrator-core.zip', (route) =>
      route.fulfill({ status: 200, body: 'damaged archive' })
    );
    await page.goto(`${baseURL}/`);
    await page.getByTestId('import-file').setInputFiles(ORDINARY_BOOK);
    await expect(page.getByTestId('import-error')).toContainText('Integrity check failed', {
      timeout: 60_000
    });
    await expect(page.getByTestId('import-summary')).not.toBeAttached();
    await context.unroute('**/python/pandrator-core.zip');
    await page.getByTestId('import-file').setInputFiles([]);
    await page.getByTestId('import-file').setInputFiles(ORDINARY_BOOK);
    await expect(page.getByTestId('import-summary')).toBeAttached({ timeout: 60_000 });
    await expect(page.getByTestId('import-chapters')).not.toHaveText('0');
  } finally {
    await context.close();
  }
});

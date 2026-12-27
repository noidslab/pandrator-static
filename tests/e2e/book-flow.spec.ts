import { expect, test } from '@playwright/test';
import { writeZip } from '../../src/lib/storage/zip';

async function epub() {
  const encode = (s: string) => new TextEncoder().encode(s);
  const entries = [
    { name: 'mimetype', data: encode('application/epub+zip') },
    {
      name: 'META-INF/container.xml',
      data: encode(
        '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'
      )
    },
    {
      name: 'OEBPS/book.opf',
      data: encode(
        '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">test-book</dc:identifier><dc:title>The Small Garden</dc:title><dc:creator>Ada Example</dc:creator><dc:language>en</dc:language></metadata><manifest><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/><item id="two" href="two.xhtml" media-type="application/xhtml+xml"/><item id="cover" href="images/cover.png" media-type="image/png" properties="cover-image"/></manifest><spine><itemref idref="one"/><itemref idref="two"/></spine></package>'
      )
    },
    ...['one', 'two'].map((name, chapter) => ({
      name: `OEBPS/${name}.xhtml`,
      data: encode(
        `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Chapter ${chapter + 1}</title></head><body><h1>Chapter ${chapter + 1}</h1>${Array.from({ length: 24 }, (_, i) => `<p>Garden passage ${chapter + 1} number ${i + 1}. The little birds sang in the branches while the gardener carefully planted flowers beside the winding path through the garden.</p>`).join('')}</body></html>`
      )
    })),
    {
      name: 'OEBPS/images/cover.png',
      data: new Uint8Array(
        Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1ioAAAAASUVORK5CYII=',
          'base64'
        )
      )
    }
  ];
  async function* input() {
    for (const entry of entries) yield { ...entry, compress: false };
  }
  const chunks = [];
  for await (const chunk of writeZip(input())) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

test('a dropped book opens at once, keeps its details, and stays light however long it is', async ({
  page
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  const dropped = await page.evaluateHandle(
    (base64) => {
      const data = new DataTransfer();
      const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
      data.items.add(new File([bytes], 'filename.epub', { type: 'application/epub+zip' }));
      return data;
    },
    (await epub()).toString('base64')
  );
  await page.locator('.import-panel').dispatchEvent('drop', { dataTransfer: dropped });
  await expect(page.getByTestId('convert')).toBeEnabled({ timeout: 60_000 });
  await expect(page.getByTestId('book-display-title')).toHaveText('The Small Garden');
  await expect(page.getByTestId('book-display-author')).toHaveText('Ada Example');
  await expect(page.getByTestId('passage')).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: /Resegment|Split|Merge|Rename|Preview segment/ })
  ).toHaveCount(0);
  const chapters = page.getByTestId('chapter');
  await chapters.first().getByTestId('chapter-toggle').click();
  await expect(page.getByTestId('passage')).toHaveCount(6);
  await chapters.nth(1).getByTestId('chapter-toggle').click();
  await expect(page.getByTestId('passage')).toHaveCount(6);
  await expect(chapters.first().getByTestId('chapter-toggle')).toHaveAttribute(
    'aria-expanded',
    'false'
  );
  await page.screenshot({ path: 'test-results/book-flow.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: 'test-results/book-flow-mobile.png', fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByRole('button', { name: 'Edit book details', exact: true }).click();
  await expect(page.getByTestId('book-title')).toHaveValue('The Small Garden');
  await expect(page.getByTestId('book-author')).toHaveValue('Ada Example');
  await expect(page.getByAltText('Book cover')).toBeVisible();
  await page.getByTestId('book-title').fill('My Garden');
  await page.getByTestId('book-author').fill('Ada Revised');
  await page.getByRole('button', { name: 'Save book details' }).click();
  await expect(page.getByText('Book details saved.')).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: 'Edit book details', exact: true }).click();
  await expect(page.getByTestId('book-author')).toHaveValue('Ada Revised');
  await expect(page.getByAltText('Book cover')).toBeVisible();
  await expect(page.getByTestId('book-display-title')).toHaveText('My Garden');
  await expect(page.getByTestId('place')).toContainText('Passage 1 of 48');
  const search = page.getByRole('searchbox', { name: 'Find in this book' });
  await search.fill('no-such-passage');
  await expect(page.getByTestId('passage')).toHaveCount(0);
  await expect(page.getByText('Nothing matches')).toBeVisible();
  await search.fill('Garden passage 2');
  await expect(page.getByTestId('passage')).toHaveCount(20);
  await expect(page.getByText('Showing the first 20 of 24.')).toBeVisible();
  await search.fill('');
  await expect(page.getByTestId('generate-preview')).toHaveCount(1);
  await page.getByText('Advanced', { exact: true }).click();
  await page.getByTestId('gpu-workers').selectOption('4');
  await expect(page.getByTestId('gpu-workers')).toHaveValue('4');
  await page.screenshot({ path: 'test-results/book-flow-options.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: 'test-results/book-flow-options-mobile.png', fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true
  );
  expect(errors).toEqual([]);
});

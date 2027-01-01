import { expect, test, type Page, type Request } from '@playwright/test';

/**
 * M01.7 / G01: production build opens as static files only.
 * The test fails if the app requests /api/, Manager endpoints, a local model
 * server, Pyodide, or any third-party origin at shell start (M01.8).
 */

const FORBIDDEN = [
  /\/api\//,
  /\/manager\b/i,
  /127\.0\.0\.1:8\d{3}/,
  /localhost:8\d{3}/,
  /pyodide/i,
  /huggingface\.co/i,
  /\.onnx(\.part\d+)?(\?|$)/i,
  /cdn\.jsdelivr\.net/i
];

let requests: Request[] = [];

function attachRecorder(page: Page): void {
  requests = [];
  page.on('request', (request) => requests.push(request));
}

function forbiddenHits(): string[] {
  return requests
    .map((request) => request.url())
    .filter((url) => FORBIDDEN.some((pattern) => pattern.test(url)));
}

test('shell loads with static assets only', async ({ page, baseURL }) => {
  attachRecorder(page);
  await page.goto('/');
  await expect(page).toHaveTitle(/Pandrator Browser/);
  await expect(page.getByRole('heading', { name: 'Pandrator', level: 1 })).toBeVisible();

  await page.locator('.device-settings > summary').click();
  // The capability report resolves asynchronously; wait for it.
  await expect(page.getByText(/Environment check|cannot run the studio yet/)).toBeVisible({
    timeout: 15_000
  });

  const forbidden = forbiddenHits();
  expect(forbidden, `forbidden requests: ${forbidden.join(', ')}`).toEqual([]);

  const crossOrigin = requests
    .map((request) => new URL(request.url()))
    .filter((url) => url.origin !== baseURL)
    .map((url) => url.href);
  expect(crossOrigin, `cross-origin requests: ${crossOrigin.join(', ')}`).toEqual([]);
});

test('addresses of the former screens lead to the one page (single entry URL)', async ({
  page
}) => {
  attachRecorder(page);
  for (const address of ['/#review', '/#library']) {
    await page.goto(address);
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Add a book' })).toBeVisible();
  }
  expect(forbiddenHits()).toEqual([]);
});

test('static server has no application API', async ({ request }) => {
  const response = await request.get('/api/v1/sessions');
  expect(response.status()).toBe(404);
});

import { clearBook, pasteBook, recordingState, saveAs } from './screens';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { parseWav } from '../../src/lib/audio/wav';

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ORDINARY_BOOK = path.join(
  WEB_ROOT,
  'tests',
  'fixtures',
  'generated',
  'ordinary-chapters.epub'
);

const PASTED_BOOK = `[[Chapter]]Offline Chapter

The lighthouse keeper climbed the spiral stairs every dusk, counting the steps the way other people count sheep. Ninety-two, always ninety-two.

By the third winter the sea had rewritten the path to the door, and the keeper laughed each time the map in the hallway disagreed with the world outside.

[[Chapter]]Second Light

New glass arrived in spring, pane by pane, wrapped in straw. The beam grew steadier, and ships stopped running onto the rocks that had earned the reef its name.`;

/**
 * Install the service worker and take control (M09.6). The first load only
 * installs; control starts with the next navigation because the worker never
 * calls clients.claim (M09.7 — an update must not seize a live session).
 */
async function warmServiceWorker(page: Page): Promise<void> {
  // Settle = fully ACTIVATED, no install/update in flight. A non-null but
  // 'activating' worker (or an install that restarts) does not control the
  // next navigation, which is the race this helper exists to avoid (M09.6).
  const settle = async (): Promise<void> => {
    await page.waitForFunction(async () => {
      const registration = await navigator.serviceWorker?.getRegistration();
      return (
        registration?.active?.state === 'activated' &&
        !registration.installing &&
        !registration.waiting
      );
    });
  };
  await page.goto('/');
  await settle();
  // Sample the registration right up to the reload so a race between settle
  // and reload is observable in the log (G15 full-suite regression hunt).
  for (let i = 0; i < 5; i++) {
    const state = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      return JSON.stringify({
        active: registration?.active?.state ?? null,
        installing: !!registration?.installing,
        waiting: !!registration?.waiting,
        controller: navigator.serviceWorker.controller !== null,
        url: location.href
      });
    });
    console.log(`warmServiceWorker pre-reload[${i}]:`, state);
    if (i < 4) await page.waitForTimeout(100);
  }
  await page.reload();
  for (let i = 0; i < 10; i++) {
    const state = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      return JSON.stringify({
        active: registration?.active?.state ?? null,
        installing: !!registration?.installing,
        waiting: !!registration?.waiting,
        controller: navigator.serviceWorker.controller !== null
      });
    });
    console.log(`warmServiceWorker post-reload[${i}]:`, state);
    const done = await page.evaluate(() => navigator.serviceWorker.controller !== null);
    if (done) return;
    await page.waitForTimeout(1000);
  }
  // The navigation above ran uncontrolled despite a settled install (observed
  // intermittently in full-suite runs). The app's own status line documents
  // the recovery: "reload once to finish installing". Settle again — install
  // must be complete by now — reload once more, and then control is mandatory.
  console.log(
    'warmServiceWorker: still uncontrolled after first reload — settling and reloading once (documented app recovery)'
  );
  await settle();
  await page.reload();
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null, undefined, {
    timeout: 60_000
  });
}

test.describe('offline readiness (M09)', () => {
  test('G15: warm online, then import, synthesize, generate, export and resume fully offline', async ({
    page,
    context
  }) => {
    test.setTimeout(600_000);
    await warmServiceWorker(page);

    // Warm the asset set online: extract (python + pyodide) and one preview
    // synthesis (model set). Both trigger cache adoption (M09.8).
    await page.getByTestId('import-file').setInputFiles(ORDINARY_BOOK);
    await expect(page.getByTestId('import-summary')).toBeAttached({ timeout: 120_000 });
    await page.getByTestId('generate-preview').click();
    await expect(page.getByTestId('tts-audio')).toBeVisible({ timeout: 300_000 });

    // All required assets cached — but the offline path has not been
    // validated yet, so "Offline ready" must NOT appear (M09.8).
    await expect(page.getByTestId('offline-status')).toContainText('offline not yet verified', {
      timeout: 180_000
    });
    await expect(page.getByTestId('offline-status')).not.toContainText('Offline ready');

    // Cut the network and reload: the shell must come from the service worker.
    await context.setOffline(true);
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Pandrator', level: 1 })).toBeVisible({
      timeout: 60_000
    });
    // A boot that completes while offline validates the offline path.
    await expect(page.getByTestId('offline-status')).toContainText('Offline ready', {
      timeout: 60_000
    });

    // Import a second book entirely offline (pyodide + python from cache).
    await clearBook(page);
    await pasteBook(page, PASTED_BOOK);
    await expect(page.getByTestId('import-segments')).toHaveText(/[1-9]/);

    // Preview synthesis offline: the model set is served by the SW (M09.6).
    await page.getByTestId('generate-preview').click();
    await expect(page.getByTestId('tts-audio')).toBeVisible({ timeout: 300_000 });

    // Record this small book offline and save it (G14, G15): a real run
    // through the durable pipeline.
    const { bytes } = await saveAs(page, 'wav');
    const parsed = parseWav(new Uint8Array(bytes).buffer);
    expect(parsed.channels).toBe(1);
    expect(parsed.bitsPerSample).toBe(16);
    expect(parsed.durationSeconds).toBeGreaterThan(0.5);

    // Still offline, the book and its recordings are there after a reload (G15).
    await page.reload();
    await expect(recordingState(page, 'complete')).toBeVisible();
    await expect(page.getByTestId('play')).toBeEnabled();
  });

  test('G06: corrupted cached asset fails verification, model-cache removal recovers', async ({
    page
  }) => {
    test.setTimeout(420_000);
    await warmServiceWorker(page);

    await page.getByTestId('import-file').setInputFiles(ORDINARY_BOOK);
    await expect(page.getByTestId('import-summary')).toBeAttached({ timeout: 120_000 });
    await page.getByTestId('generate-preview').click();
    await expect(page.getByTestId('tts-audio')).toBeVisible({ timeout: 300_000 });

    // Corrupt the cached tokenizer config. A warm engine already owns its
    // verified tokenizer in memory; a fresh worker must verify cache bytes
    // before loading them (M09.4/M09.7).
    const corrupted = await page.evaluate(async () => {
      const names = await caches.keys();
      const assetCache = names.find((name) => name.includes('-assets-model-'));
      if (!assetCache) return 'no asset cache';
      const cache = await caches.open(assetCache);
      await cache.put(
        'models/kokoro/tokenizer_config.json',
        new Response('corrupted-by-test', {
          headers: { 'Content-Type': 'application/json' }
        })
      );
      const served = await (await fetch('models/kokoro/tokenizer_config.json')).text();
      return served.startsWith('corrupted-by-test')
        ? 'ok'
        : `fetch still serves: ${served.slice(0, 40)}`;
    });
    expect(corrupted).toBe('ok');

    // Reload retires the in-memory engine. The next initialization must
    // reject the corrupt cached file before inference.
    await page.reload();
    await clearBook(page);
    await page.getByTestId('import-file').setInputFiles(ORDINARY_BOOK);
    await expect(page.getByTestId('import-summary')).toBeAttached({ timeout: 120_000 });
    await page.getByTestId('generate-preview').click();
    await expect(page.getByTestId('tts-error')).toContainText('drift', { timeout: 120_000 });

    // Recovery: the model-cache removal action (project data untouched).
    await page
      .locator('.device-settings')
      .evaluate((element) => ((element as HTMLDetailsElement).open = true));
    await page.getByTestId('clear-model-cache').click();
    await expect(page.getByTestId('model-cache-notice')).toContainText('Model cache removed');
    await expect(page.getByTestId('offline-status')).toContainText('assets missing');

    // Retry re-downloads and succeeds (recovery path, no dead end).
    await page.getByTestId('generate-preview').click();
    await expect(page.getByTestId('tts-audio')).toBeVisible({ timeout: 300_000 });
    await expect(page.getByTestId('tts-error')).toHaveCount(0);
  });

  test('a stuck service worker is dropped, a healthy one is kept', async ({ page, context }) => {
    test.setTimeout(120_000);
    await warmServiceWorker(page);
    const registered = () =>
      page.evaluate(async () => (await navigator.serviceWorker.getRegistration()) !== undefined);

    // Offline with nothing saved yet: the worker answers, so it is not to blame.
    await context.setOffline(true);
    await page.getByTestId('import-file').setInputFiles(ORDINARY_BOOK);
    await expect(page.getByTestId('import-error')).toContainText('Check your connection', {
      timeout: 30_000
    });
    expect(await registered()).toBe(true);

    // The same failure while the worker does not answer at all.
    await page.evaluate(() => (ServiceWorker.prototype.postMessage = () => {}));
    await page.getByTestId('import-file').setInputFiles(ORDINARY_BOOK);
    await expect(page.getByTestId('import-error')).toContainText('Reload this page', {
      timeout: 30_000
    });
    await context.setOffline(false);
    await page.reload();
    await page.getByTestId('import-file').setInputFiles(ORDINARY_BOOK);
    await expect(page.getByTestId('play')).toBeVisible({ timeout: 60_000 });
  });

  test('M09.5: cancel stops an in-flight download and a retry succeeds', async ({ page }) => {
    test.setTimeout(420_000);
    // Slow down model requests. On this first (uncontrolled) load the worker
    // hits the network stack directly, so page.route sees the fetches; even
    // without the delay the model-load phase leaves a usable cancel window.
    await page.route('**/models/kokoro/**', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      try {
        await route.continue();
      } catch {
        // The request was aborted by the cancel (or already handled).
      }
    });

    await page.goto('/');
    await page.getByTestId('import-file').setInputFiles(ORDINARY_BOOK);
    await expect(page.getByTestId('import-summary')).toBeAttached({ timeout: 120_000 });
    await page.getByTestId('generate-preview').click();

    // The cancel control exists during download/verify/model-load (M09.5).
    await expect(page.getByTestId('tts-cancel')).toBeVisible({ timeout: 60_000 });
    await page.getByTestId('tts-cancel').click();
    await expect(page.getByTestId('tts-error')).toHaveText('Cancelled.', {
      timeout: 60_000
    });

    // A retry after cancel proceeds normally (no poisoned worker).
    await page.unroute('**/models/kokoro/**');
    await page.getByTestId('generate-preview').click();
    await expect(page.getByTestId('tts-audio')).toBeVisible({ timeout: 300_000 });
    await expect(page.getByTestId('tts-error')).toHaveCount(0);
  });
});

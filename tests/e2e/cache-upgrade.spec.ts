import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { stampCacheVersions } from '../../scripts/cache-versions.mjs';

/** Exercise the actual service-worker lifecycle without changing the live dist
 * directory or downloading models. Real inference/offline tests run separately. */
test('a Python-only update waits for active tabs and preserves the model cache', async ({
  browser
}) => {
  let revision = 'v1';
  let activatedV2: (() => void) | undefined;
  const activation = new Promise<void>((resolve) => {
    activatedV2 = resolve;
  });
  const requests = new Map<string, number>();
  const source = readFileSync(new URL('../../public/sw.js', import.meta.url), 'utf8');
  const server = createServer((request, response) => {
    const url = new URL(request.url!, 'http://localhost');
    response.setHeader('Cache-Control', 'no-store');
    if (url.pathname === '/sw.js') {
      response.setHeader('Content-Type', 'text/javascript');
      const code = stampCacheVersions(source, {
        shell: 'same shell',
        model: 'same model',
        supertonic: 'same voices',
        phonon: 'same small model',
        python: revision,
        runtime: 'same runtime'
      });
      response.end(
        `${code}\nself.addEventListener('activate', event => event.waitUntil(fetch('/activated?version=${revision}')));`
      );
    } else if (url.pathname === '/activated') {
      if (url.searchParams.get('version') === 'v2') activatedV2?.();
      response.end('ok');
    } else if (url.pathname === '/precache-manifest.json') {
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify(['./assets/app-v1.js']));
    } else if (url.pathname.startsWith('/models/') || url.pathname.startsWith('/python/')) {
      requests.set(url.pathname, (requests.get(url.pathname) ?? 0) + 1);
      response.end(url.pathname.startsWith('/models/') ? 'unchanged model' : revision);
    } else {
      response.setHeader('Content-Type', 'text/html');
      response.end('<!doctype html><title>Cache upgrade fixture</title>');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('server did not bind');
  const origin = `http://127.0.0.1:${address.port}`;
  const context = await browser.newContext();
  try {
    let page = await context.newPage();
    await page.goto(origin);
    await page.evaluate(async () => {
      await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
    });
    await page.reload();
    await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
    const readAssets = () =>
      page.evaluate(async () =>
        Promise.all([
          fetch('/models/kokoro/model.bin').then((r) => r.text()),
          fetch('/python/pandrator-core.zip').then((r) => r.text())
        ])
      );
    expect(await readAssets()).toEqual(['unchanged model', 'v1']);
    revision = 'v2';
    await page.evaluate(async () => (await navigator.serviceWorker.getRegistration())!.update());
    await expect
      .poll(() =>
        page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.waiting?.state)
      )
      .toBe('installed');
    // An active generation tab would still be controlled by this old worker.
    expect(await readAssets()).toEqual(['unchanged model', 'v1']);
    await page.close();
    await activation;
    page = await context.newPage();
    await page.goto(origin);
    await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
    expect(await readAssets()).toEqual(['unchanged model', 'v2']);
    expect(requests.get('/models/kokoro/model.bin')).toBe(1);
    expect(requests.get('/python/pandrator-core.zip')).toBe(2);
  } finally {
    await context.close();
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve()))
    );
  }
});

import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FIXTURE = path.join(WEB_ROOT, 'tests', 'fixtures', 'generated', 'ordinary-chapters.epub');
const PORT = 4175;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const BASE = '/pandrator/';

async function waitForServer(origin: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const response = await fetch(`${origin}${BASE}`);
      if (response.ok) return;
    } catch {
      // not up yet
    }
    if (Date.now() > deadline) throw new Error(`static server at ${origin} never came up`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/**
 * M09.9 / M09.11: the production build below a non-root URL path. Worker
 * URLs, Python package URLs, model paths and the service-worker scope must
 * all stay correct under the prefix, and cross-origin isolation must actually
 * be established (COOP/COEP verified together with the model responses).
 */
test('build works below a non-root URL path with isolated responses', async ({ page }) => {
  test.setTimeout(600_000);
  const server: ChildProcess = spawn(
    'node',
    [
      'scripts/serve-static.mjs',
      'dist',
      '--port',
      String(PORT),
      '--base',
      BASE,
      '--cross-origin-isolated'
    ],
    { cwd: WEB_ROOT, stdio: 'ignore' }
  );
  const badResponses: string[] = [];
  page.on('response', (response) => {
    if (response.status() >= 400 && response.url().startsWith(ORIGIN)) {
      badResponses.push(`${response.status()} ${response.url()}`);
    }
  });
  try {
    await waitForServer(ORIGIN);

    await page.goto(`${ORIGIN}${BASE}`);
    await expect(page.getByRole('heading', { name: 'Pandrator', level: 1 })).toBeVisible({
      timeout: 60_000
    });

    // COOP/COEP headers must be in effect under the prefix (M09.11).
    expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);

    // The worker controls the prefixed scope (M09.9).
    const scope = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      return registration?.scope ?? null;
    });
    expect(scope).toBe(`${ORIGIN}${BASE}`);

    // Text worker + Python packages resolve below the prefix.
    await page.getByTestId('import-file').setInputFiles(FIXTURE);
    await expect(page.getByTestId('import-summary')).toBeAttached({ timeout: 120_000 });
    await expect(page.getByTestId('import-chapters')).not.toHaveText('0');

    // Model assets + inference engine resolve below the prefix.
    await page.getByTestId('generate-preview').click();
    await expect(page.getByTestId('tts-audio')).toBeVisible({ timeout: 300_000 });
    const diagnostics = (await page.getByTestId('tts-diagnostics').textContent()) ?? '';
    expect(diagnostics).toMatch(/backend (wasm|webgpu)/);

    expect(badResponses).toEqual([]);
  } finally {
    server.kill('SIGTERM');
  }
});

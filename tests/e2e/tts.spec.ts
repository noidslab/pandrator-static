import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { parseWav } from '../../src/lib/audio/wav';

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ORDINARY_BOOK = path.join(
  WEB_ROOT,
  'tests',
  'fixtures',
  'generated',
  'ordinary-chapters.epub'
);

/**
 * M03.3 / M03.8: real Kokoro inference on the WASM backend, producing a
 * downloadable WAV — with every cross-origin request aborted first, so a
 * single CDN byte would fail the test (M09.7 offline gate).
 */
test('real offline TTS produces a valid WAV through the whole slice', async ({ page, baseURL }) => {
  test.setTimeout(300_000);
  const crossOriginAttempts: string[] = [];
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin === baseURL) {
      return route.continue();
    }
    crossOriginAttempts.push(url.href);
    return route.abort();
  });

  await page.goto('/');
  await page.getByTestId('import-file').setInputFiles(ORDINARY_BOOK);
  await expect(page.getByTestId('import-summary')).toBeAttached({ timeout: 60_000 });
  await expect(page.getByTestId('tts-panel')).toBeVisible();
  await page.getByTestId('generate-preview').click();
  await expect(page.getByTestId('tts-audio')).toBeVisible({ timeout: 240_000 });
  const diagnostics = (await page.getByTestId('tts-diagnostics').textContent()) ?? '';
  // M03.7: sample rate from the model, backend recorded, no clipping peak.
  expect(diagnostics).toContain('24000 Hz');
  expect(diagnostics).toMatch(/backend (wasm|webgpu)/);
  const peakMatch = /peak ([0-9.]+)/.exec(diagnostics);
  expect(peakMatch).not.toBeNull();
  expect(Number(peakMatch?.[1])).toBeLessThanOrEqual(1);
  expect(Number(peakMatch?.[1])).toBeGreaterThan(0);

  // Headless Chromium has no usable WebGPU here, so the UI must explain the
  // WASM fallback rather than silently claiming GPU inference (M03.6).
  const fallback = await page.getByTestId('tts-fallback').textContent();
  expect(fallback ?? '').toMatch(/WebGPU is not available|fell back to WASM/);

  const bytes = await page
    .getByTestId('tts-audio')
    .evaluate(async (element) =>
      Array.from(
        new Uint8Array(await (await fetch((element as HTMLAudioElement).src)).arrayBuffer())
      )
    );
  expect(bytes.length).toBeGreaterThan(44);
  const parsed = parseWav(new Uint8Array(bytes).buffer);
  expect(parsed.channels).toBe(1);
  expect(parsed.bitsPerSample).toBe(16);
  expect(parsed.sampleRate).toBe(24_000);
  // Real speech: at least half a second of narration from ~500 chars.
  expect(parsed.durationSeconds).toBeGreaterThan(0.5);
  expect(parsed.durationSeconds).toBeLessThan(120);

  // No third-party origin may have been contacted while loading the model,
  // voices, ORT binaries, or phonemizer data.
  expect(crossOriginAttempts).toEqual([]);
});

test('preview cancellation interrupts active inference and a fresh worker can retry', async ({
  page
}) => {
  test.setTimeout(300_000);
  await page.goto('/');
  await page.getByTestId('import-file').setInputFiles(ORDINARY_BOOK);
  await expect(page.getByTestId('import-summary')).toBeAttached({ timeout: 60_000 });
  await page.getByTestId('generate-preview').click();
  await expect(page.getByTestId('tts-progress')).toHaveText('Synthesizing speech…', {
    timeout: 180_000
  });
  await page.getByTestId('tts-cancel').click();
  await expect(page.getByTestId('tts-error')).toHaveText('Cancelled.', { timeout: 5_000 });
  await expect(page.getByTestId('tts-audio')).not.toBeVisible();
  await page.getByTestId('generate-preview').click();
  await expect(page.getByTestId('tts-audio')).toBeVisible({ timeout: 180_000 });
  await expect(page.getByTestId('tts-error')).not.toBeVisible();
});

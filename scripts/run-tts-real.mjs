#!/usr/bin/env node
/**
 * `npm run test:tts-real` — real-model TTS smoke test (never mocks).
 *
 * Serves the production static build, drives it in headless Chromium, runs a
 * real Kokoro synthesis through the UI, then decodes the returned WAV bytes
 * and measures the samples. The run FAILS unless:
 *   - the reported backend is one of the real backends ('webgpu' | 'wasm'),
 *   - the WAV decodes to >= 0.5 s of audio,
 *   - the peak amplitude is audible (>= 0.01) — a placeholder/mock silence
 *     can never pass.
 *
 * Environment: TTS_REAL_PORT (default 4517).
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import {
  assertRealAudio,
  importFixture,
  requireBuiltDist,
  requireFixture,
  runPreviewOnce,
  startStaticServer,
  waitForServer
} from './tts-harness.mjs';

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env['TTS_REAL_PORT'] ?? 4517);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const FIXTURE = path.join(WEB_ROOT, 'tests', 'fixtures', 'generated', 'ordinary-chapters.epub');

function log(message) {
  console.log(`[tts-real] ${message}`);
}

async function main() {
  requireBuiltDist(WEB_ROOT);
  requireFixture(FIXTURE);

  const server = startStaticServer(WEB_ROOT, PORT);
  let browser = null;
  try {
    await waitForServer(ORIGIN);
    browser = await chromium.launch();
    // Block the service worker here so warm-run request counts cannot be
    // hidden by its cache. Offline behavior has its own browser suite.
    const page = await browser.newPage({ serviceWorkers: 'block' });
    const modelRequests = [];
    page.on('request', (request) => {
      if (new URL(request.url()).pathname.includes('/models/kokoro/')) {
        modelRequests.push(`${request.method()} ${new URL(request.url()).pathname}`);
      }
    });
    page.setDefaultTimeout(120_000);

    log('importing fixture through the production build…');
    await importFixture(page, ORIGIN, FIXTURE);

    log('running real synthesis (model download may occur on first run)…');
    const run = await runPreviewOnce(page);
    assertRealAudio(run);
    const expect = process.env['TTS_EXPECT_BACKEND'];
    if (expect && run.parsed.backend !== expect) {
      throw new Error(
        `expected backend=${expect} but got backend=${run.parsed.backend} ` +
          '(hardware offload changed — verify the GPU/WASM selection)'
      );
    }

    log(
      `PASS — real synthesis verified: backend=${run.parsed.backend} ` +
        `sampleRate=${run.wav.sampleRate} duration=${run.wav.durationSeconds.toFixed(3)}s ` +
        `peak=${run.wav.peak.toFixed(4)} rms=${run.wav.rms.toFixed(4)} ` +
        `engine=${run.parsed.engineLoadMs}ms synthesis=${run.parsed.synthesisMs}ms ` +
        `total=${run.elapsedMs}ms`
    );
    const coldRequests = modelRequests.length;
    const warm = await runPreviewOnce(page, run.src);
    assertRealAudio(warm);
    const warmRequests = modelRequests.slice(coldRequests);
    if (warm.parsed.engineLoadMs !== 0 || warmRequests.length !== 0) {
      throw new Error(
        `warm synthesis repeated setup: engine=${warm.parsed.engineLoadMs}ms requests=${JSON.stringify(warmRequests)}`
      );
    }
    if (warm.parsed.backend !== run.parsed.backend) {
      throw new Error('warm synthesis changed backend');
    }
    log(
      `PASS — warm synthesis: backend=${warm.parsed.backend} ` +
        `duration=${warm.wav.durationSeconds.toFixed(3)}s engine=${warm.parsed.engineLoadMs}ms ` +
        `synthesis=${warm.parsed.synthesisMs}ms total=${warm.elapsedMs}ms ` +
        `model requests: cold=${coldRequests} warm=${warmRequests.length}`
    );
  } finally {
    if (browser) await browser.close();
    server.kill('SIGTERM');
  }
}

main().catch((error) => {
  console.error(`[tts-real] FAIL: ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
  setTimeout(() => process.exit(1), 500);
});

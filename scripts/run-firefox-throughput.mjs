// Bounded passage-size and concurrency comparison, no book import or CPU fallback.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { startStaticServer, waitForServer } from './tts-harness.mjs';

assert.ok(process.env.FIREFOX_EXECUTABLE && process.env.GPU_BENCH_OUTPUT);
const root = fileURLToPath(new URL('../', import.meta.url));
const server = startStaticServer(root, 4526);
const report = { at: new Date().toISOString(), results: [] };
let browser;
try {
  await waitForServer('http://127.0.0.1:4526');
  browser = await puppeteer.launch({
    browser: 'firefox',
    executablePath: process.env.FIREFOX_EXECUTABLE,
    headless: false,
    args: ['-no-remote'],
    extraPrefsFirefox: { 'dom.webgpu.enabled': true, 'dom.webgpu.workers.enabled': true }
  });
  report.browser = await browser.version();
  const page = await browser.newPage();
  await page.setRequestInterception(true);
  page.on('request', (request) =>
    request.url().startsWith('http://127.0.0.1:4526/') ? request.continue() : request.abort()
  );
  await page.goto('http://127.0.0.1:4526/');
  report.results = await page.evaluate(async () => {
    const workers = [new Worker('/benchmark/throughput.js', { type: 'module' })];
    const request = (worker, texts) =>
      new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('60 second request limit')), 60_000);
        worker.onmessage = ({ data }) => {
          clearTimeout(timeout);
          if (data.error) reject(new Error(data.error));
          else resolve(data);
        };
        worker.onerror = (event) => {
          clearTimeout(timeout);
          reject(new Error(event.message));
        };
        worker.postMessage({ texts });
      });
    const sentences = [
      'The rain had stopped by morning.',
      'A narrow path led through the garden.',
      'The birds were already singing, and the windows shone in the sun.'
    ];
    const paragraph = sentences.join(' ');
    const results = [];
    const measure = async (name, tasks) => {
      const start = performance.now();
      const outputs = await Promise.all(tasks.map(([worker, texts]) => request(worker, texts)));
      const wallMs = performance.now() - start;
      const audioSeconds = outputs
        .flatMap((o) => o.samples)
        .reduce((sum, s) => sum + s.audioSeconds, 0);
      results.push({
        name,
        wallMs,
        audioSeconds,
        realtimeFactor: (audioSeconds * 1000) / wallMs,
        outputs
      });
    };
    try {
      // Warm both shapes; then alternate order to reduce first-shape bias.
      await measure('warmup', [[workers[0], [...sentences, paragraph]]]);
      await measure('sentences-1', [[workers[0], sentences]]);
      await measure('paragraph-1', [[workers[0], [paragraph]]]);
      await measure('paragraph-2', [[workers[0], [paragraph]]]);
      await measure('sentences-2', [[workers[0], sentences]]);
      await measure('one-worker-two-passages', [[workers[0], [paragraph, paragraph]]]);
      workers.push(new Worker('/benchmark/throughput.js', { type: 'module' }));
      await measure('second-worker-warmup', [[workers[1], [paragraph]]]);
      await measure(
        'two-workers-two-passages-1',
        workers.map((w) => [w, [paragraph]])
      );
      await measure(
        'two-workers-two-passages-2',
        workers.map((w) => [w, [paragraph]])
      );
      await measure('one-worker-two-passages-2', [[workers[0], [paragraph, paragraph]]]);
      return results;
    } finally {
      workers.forEach((w) => w.terminate());
    }
  });
  for (const { name, wallMs, realtimeFactor } of report.results)
    console.log(JSON.stringify({ name, wallMs, realtimeFactor }));
  report.ok = true;
} catch (error) {
  report.error = String(error);
  process.exitCode = 1;
} finally {
  writeFileSync(process.env.GPU_BENCH_OUTPUT, JSON.stringify(report, null, 2));
  await browser?.close();
  server.kill();
}

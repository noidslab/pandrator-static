// Short, opt-in Firefox experiment. Adds no production behavior.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { startStaticServer, waitForServer } from './tts-harness.mjs';
assert.ok(process.env.FIREFOX_EXECUTABLE && process.env.GPU_BENCH_OUTPUT);
const root = fileURLToPath(new URL('../', import.meta.url));
const server = startStaticServer(root, 4527);
const report = { at: new Date().toISOString(), concurrentUserGpuWork: true, results: [] };
let browser;
const watchdog = setTimeout(() => {
  report.error = 'Two-minute total benchmark limit';
  writeFileSync(process.env.GPU_BENCH_OUTPUT, JSON.stringify(report, null, 2));
  if (browser?.process()?.pid)
    execFileSync('taskkill', ['/PID', String(browser.process().pid), '/T', '/F']);
  server.kill();
  process.exit(1);
}, 120_000);
try {
  await waitForServer('http://127.0.0.1:4527');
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
  page.on('request', (r) =>
    r.url().startsWith('http://127.0.0.1:4527/') ? r.continue() : r.abort()
  );
  console.log('Browser ready; opening isolated benchmark page');
  await page.goto('http://127.0.0.1:4527/');
  console.log('Starting short model measurements');
  report.results = await page.evaluate(async () => {
    const results = [];
    const worker = new Worker('/benchmark/preprocessing.js', { type: 'module' });
    const texts = [
      'The rain had stopped by morning. A narrow path led through the garden. The birds were already singing, and the windows shone in the sun.',
      'The wind had stopped by evening. A narrow path led through the forest. The birds were already sleeping, and the windows shone in the moonlight.'
    ];
    const run = async (mode, label) => {
      const result = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('60-second request limit')), 60_000);
        worker.onmessage = ({ data }) => {
          clearTimeout(timer);
          resolve(data);
        };
        worker.onerror = (event) => {
          clearTimeout(timer);
          reject(new Error(event.message));
        };
        worker.postMessage({ mode, texts });
      });
      results.push({ label, ...result });
      if (result.error && mode !== 'batch-probe') throw new Error(result.error);
    };
    try {
      await run('normal', 'warmup');
      await run('normal', 'baseline-1');
      await run('cached', 'cached-1');
      await run('ahead', 'ahead-1');
      await run('ahead', 'ahead-2');
      await run('cached', 'cached-2');
      await run('normal', 'baseline-2');
      // Invalid shapes can poison a session; do this last.
      await run('batch-probe', 'batch-size-two');
      return results;
    } finally {
      worker.terminate();
    }
  });
  report.ok = true;
  console.log(JSON.stringify(report));
} catch (error) {
  report.error = String(error);
  process.exitCode = 1;
} finally {
  clearTimeout(watchdog);
  writeFileSync(process.env.GPU_BENCH_OUTPUT, JSON.stringify(report, null, 2));
  await browser?.close();
  server.kill();
}

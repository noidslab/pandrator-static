// Short, opt-in Firefox experiment (optional Edge comparison). Adds no production behavior.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { startStaticServer, waitForServer } from './tts-harness.mjs';
assert.ok(process.env.FIREFOX_EXECUTABLE && process.env.GPU_BENCH_OUTPUT);
const root = fileURLToPath(new URL('../', import.meta.url));
const server = startStaticServer(root, 4528);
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
  await waitForServer('http://127.0.0.1:4528');
  const edge = process.env.GPU_BENCH_EDGE_EXECUTABLE;
  browser = await puppeteer.launch({
    browser: edge ? 'chrome' : 'firefox',
    executablePath: edge || process.env.FIREFOX_EXECUTABLE,
    headless: false,
    args: edge ? ['--no-first-run'] : ['-no-remote'],
    extraPrefsFirefox: { 'dom.webgpu.enabled': true, 'dom.webgpu.workers.enabled': true }
  });
  report.browser = await browser.version();
  const page = await browser.newPage();
  page.on('console', (message) => {
    const line = message.text();
    console.log(line.slice(0, 500));
    (report.progress ??= []).push(line);
  });
  await page.setRequestInterception(true);
  page.on('request', (r) =>
    r.url().startsWith('http://127.0.0.1:4528/') ? r.continue() : r.abort()
  );
  console.log('Browser ready; opening isolated benchmark page');
  await page.goto('http://127.0.0.1:4528/');
  console.log('Starting short model measurements');
  report.results = await page.evaluate(
    async ({
      optimized,
      threads,
      checkCells,
      readback,
      captureShaders,
      pumpReadbacks,
      comparePump,
      compareConv
    }) => {
      const worker = new Worker(readback ? '/benchmark/readback.js' : '/benchmark/profile.js', {
        type: 'module'
      });
      try {
        return await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('90-second profile limit')), 90_000);
          worker.onmessage = ({ data }) => {
            if (data.done || data.error) {
              clearTimeout(timer);
              resolve(data);
            } else console.log(JSON.stringify(data));
          };
          worker.onerror = (event) => {
            clearTimeout(timer);
            reject(new Error(event.message));
          };
          worker.postMessage({
            timestamps: true,
            optimized,
            threads,
            checkCells,
            captureShaders,
            pumpReadbacks,
            comparePump,
            compareConv
          });
        });
      } finally {
        worker.terminate();
      }
    },
    {
      optimized: process.env.GPU_BENCH_OPTIMIZED === '1',
      checkCells: !!edge && process.env.GPU_BENCH_READBACK !== '1',
      readback: process.env.GPU_BENCH_READBACK === '1',
      captureShaders: process.env.GPU_BENCH_CAPTURE_SHADERS === '1',
      pumpReadbacks: process.env.GPU_BENCH_PUMP_READBACKS === '1',
      comparePump: process.env.GPU_BENCH_COMPARE_PUMP === '1',
      compareConv: process.env.GPU_BENCH_COMPARE_CONV === '1',
      threads: Number(process.env.GPU_BENCH_WASM_THREADS || 0)
    }
  );
  if (report.results.error) throw new Error(report.results.error);
  report.ok = true;
  console.log(
    JSON.stringify({
      ok: report.ok,
      runs: report.results.runs.map((r) => ({
        elapsedMs: r.elapsedMs,
        mapWaitUnionMs: r.mapWaitUnionMs,
        apiHostMs: r.apiHostMs
      })),
      logCount: report.results.logs.length
    })
  );
} catch (error) {
  report.error = String(error);
  process.exitCode = 1;
} finally {
  clearTimeout(watchdog);
  writeFileSync(process.env.GPU_BENCH_OUTPUT, JSON.stringify(report, null, 2));
  await browser?.close();
  server.kill();
}

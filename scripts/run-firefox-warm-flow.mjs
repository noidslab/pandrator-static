/** Two short real GPU requests through the production UI: preview -> Play. */
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { startStaticServer, waitForServer } from './tts-harness.mjs';
assert.ok(process.env.FIREFOX_EXECUTABLE && process.env.GPU_BENCH_OUTPUT);
const root = fileURLToPath(new URL('../', import.meta.url));
const server = startStaticServer(root, 4525);
let browser;
const report = { at: new Date().toISOString(), ok: false };
const parallel = process.env.GPU_BENCH_PARALLEL_FLOW === '1';
const workers = parallel ? Number(process.env.GPU_BENCH_WORKERS || 2) : 1;
assert.ok([1, 2, 3, 4].includes(workers));
report.requestedWorkers = workers;
report.mode = parallel ? 'parallel-generation' : 'preview-to-generation';
try {
  await waitForServer('http://127.0.0.1:4525');
  browser = await puppeteer.launch({
    browser: 'firefox',
    executablePath: process.env.FIREFOX_EXECUTABLE,
    headless: false,
    args: ['-no-remote'],
    extraPrefsFirefox: { 'dom.webgpu.enabled': true, 'dom.webgpu.workers.enabled': true }
  });
  report.browser = await browser.version();
  const page = await browser.newPage();
  page.setDefaultTimeout(90_000);
  const optimizationFacts = [];
  page.on('console', (message) => {
    const text = message.text();
    const prefix = 'KOKORO_WEBGPU_OPTIMIZATIONS ';
    if (text.startsWith(prefix)) optimizationFacts.push(JSON.parse(text.slice(prefix.length)));
  });
  await page.evaluateOnNewDocument(() => {
    window.speechFacts = [];
    // Loading the voice ahead of time speaks one word of its own.
    window.warmUps = new Set();
    window.speechWorkers = 0;
    window.activeSpeech = 0;
    window.maxActiveSpeech = 0;
    const OriginalWorker = window.Worker;
    window.Worker = class extends OriginalWorker {
      constructor(url, options) {
        super(url, options);
        if (options?.name === 'pandrator-tts') window.speechWorkers++;
        this.addEventListener('message', ({ data }) => {
          if (data?.type === 'synth-result' && !window.warmUps.has(data.requestId)) {
            window.activeSpeech--;
            const { pcm, ...facts } = data.result;
            window.speechFacts.push({ ...facts, samples: pcm.length });
          }
        });
      }
      postMessage(message, ...args) {
        if (message?.runToken === 'warm-up') window.warmUps.add(message.requestId);
        else if (message?.type === 'synthesize') {
          window.activeSpeech++;
          window.maxActiveSpeech = Math.max(window.maxActiveSpeech, window.activeSpeech);
        }
        return super.postMessage(message, ...args);
      }
    };
  });
  await page.goto('http://127.0.0.1:4525/');
  await page.waitForSelector('[data-testid="import-paste"]');
  await page.evaluate(() => (document.querySelector('details.paste').open = true));
  const text = 'Hello my friend. Welcome to the garden.';
  await page.type(
    '[data-testid="import-paste"]',
    parallel ? [1, 2, 3, 4].map((n) => `[[Chapter]] Chapter ${n}\n${text}`).join('\n\n') : text
  );
  await page.click('[data-testid="import-paste-button"]');
  await page.waitForSelector('[data-testid="import-summary"]');
  await page.waitForSelector('[data-testid="play"]');
  if (!parallel) {
    await page.waitForSelector('[data-testid="generate-preview"]');
    await page.waitForFunction(
      () => !document.querySelector('[data-testid="generate-preview"]').disabled
    );
    await page.click('[data-testid="generate-preview"]');
    await page.waitForSelector('[data-testid="tts-audio"]');
  }
  if (parallel) {
    await page.evaluate(() => (document.querySelector('.advanced').open = true));
    await page.select('[data-testid="gpu-workers"]', String(workers));
  }
  const generationStarted = Date.now();
  await page.click('[data-testid="convert"]');
  await page.waitForSelector('[data-testid="recording-state"][data-state="complete"]');
  Object.assign(
    report,
    await page.evaluate(() => ({
      workers: window.speechWorkers,
      requests: window.speechFacts,
      maxActive: window.maxActiveSpeech,
      throughput: document.querySelector('[data-testid="recording-throughput"]')?.textContent.trim()
    }))
  );
  report.generationWallMs = Date.now() - generationStarted;
  report.optimizations = optimizationFacts;
  assert.ok(optimizationFacts.length > 0, 'production optimization diagnostics received');
  for (const facts of optimizationFacts) {
    assert.ok(facts.lstmDispatches > 0 && facts.convShaders > 0 && facts.readbackSubmits > 0);
  }
  assert.equal(report.workers, parallel ? workers : 1);
  assert.equal(report.requests.length, parallel ? 4 : 2);
  assert.equal(report.maxActive, parallel ? workers : 1);
  for (const request of report.requests) {
    assert.equal(request.backend, 'webgpu');
    assert.ok(request.samples > 0 && request.maxAbsSample > 0 && request.maxAbsSample <= 1);
  }
  assert.ok(/×\s*real time/.test(report.throughput));
  if (parallel) {
    assert.equal(report.requests.filter((r) => r.engineLoadMs === 0).length, 5 - workers);
    // Playing on reuses all saved takes, regardless of completion order.
    await page.click('[aria-label="Next passage"]');
    assert.equal(await page.evaluate(() => window.speechFacts.length), 4);
    await page.reload();
    await page.waitForFunction(
      (count) => document.querySelector('[data-testid="gpu-workers"]')?.value === String(count),
      {},
      workers
    );
  } else assert.ok(report.requests.every((request) => request.engineLoadMs === 0));
  report.ok = true;
  console.log(JSON.stringify(report));
} catch (error) {
  report.error = String(error);
  throw error;
} finally {
  writeFileSync(process.env.GPU_BENCH_OUTPUT, JSON.stringify(report, null, 2));
  await browser?.close();
  server.kill();
}

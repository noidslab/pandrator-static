/** Real Firefox hardware regression. Runs in an isolated profile, never the user's profile. */
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { startStaticServer, waitForServer } from './tts-harness.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const port = Number(process.env.TTS_REAL_PORT ?? 4519);
const origin = `http://127.0.0.1:${port}`;
const executablePath = process.env.FIREFOX_EXECUTABLE;
if (!executablePath)
  throw new Error('Set FIREFOX_EXECUTABLE to native Firefox (a hardware GPU is required).');
const server = startStaticServer(root, port);
let browser;
try {
  await waitForServer(origin);
  browser = await puppeteer.launch({
    browser: 'firefox',
    executablePath,
    headless: false,
    args: ['-no-remote'],
    extraPrefsFirefox: { 'dom.webgpu.enabled': true, 'dom.webgpu.workers.enabled': true }
  });
  const page = await browser.newPage();
  page.setDefaultTimeout(180_000);
  await page.goto(origin);
  const result = await page.evaluate(async () => {
    const urls = await (await fetch('precache-manifest.json')).json();
    const url = new URL(
      urls.find((u) => /tts.worker.*js$/.test(u)),
      location.href
    ).href;
    // Observe actual GPU dispatches inside the production worker. No model/output mocks.
    function instrument() {
      const audit = { dispatches: 0, submissions: 0, errors: [] };
      const dispatch = GPUComputePassEncoder.prototype.dispatchWorkgroups;
      GPUComputePassEncoder.prototype.dispatchWorkgroups = function (...args) {
        audit.dispatches++;
        return dispatch.apply(this, args);
      };
      const submit = GPUQueue.prototype.submit;
      GPUQueue.prototype.submit = function (...args) {
        audit.submissions++;
        return submit.apply(this, args);
      };
      const request = GPUAdapter.prototype.requestDevice;
      GPUAdapter.prototype.requestDevice = async function (...args) {
        const device = await request.apply(this, args);
        device.addEventListener('uncapturederror', (e) => audit.errors.push(e.error.message));
        return device;
      };
      const send = self.postMessage.bind(self);
      self.postMessage = (message, ...args) => send({ ...message, audit }, ...args);
    }
    const blob = URL.createObjectURL(
      new Blob(
        [
          `(${instrument.toString()})();await import(${JSON.stringify(url)});self.postMessage({type:'ready'});`
        ],
        { type: 'text/javascript' }
      )
    );
    const worker = new Worker(blob, { type: 'module' });
    try {
      return await new Promise((resolve, reject) => {
        worker.onerror = (event) => reject(new Error(event.message));
        worker.onmessage = ({ data }) => {
          if (data.type === 'ready')
            worker.postMessage({
              type: 'synthesize',
              requestId: 'firefox',
              projectId: 'test',
              runToken: 'test',
              text: 'eyo whats up buddy bopy.',
              voice: 'af_heart',
              preferDevice: 'webgpu'
            });
          if (data.type === 'synth-error') reject(new Error(data.error));
          if (data.type === 'synth-result')
            resolve({
              userAgent: navigator.userAgent,
              ...data.result,
              pcm: Array.from(data.result.pcm),
              audit: data.audit
            });
        };
      });
    } finally {
      worker.terminate();
      URL.revokeObjectURL(blob);
    }
  });
  assert.equal(result.backend, 'webgpu');
  assert.ok(result.audit.dispatches > 0 && result.audit.submissions > 0);
  assert.deepEqual(result.audit.errors, []);
  assert.ok(result.pcm.length > 12000 && result.pcm.every(Number.isFinite));
  assert.ok(result.maxAbsSample > 0.01 && result.maxAbsSample <= 1);
  assert.ok(!result.backendNote?.includes('normalized'), 'unexpected model overshoot');
  if (process.env.FIREFOX_AUDIO_OUTPUT) {
    const bytes = Buffer.alloc(44 + result.pcm.length * 2);
    bytes.write('RIFF');
    bytes.writeUInt32LE(bytes.length - 8, 4);
    bytes.write('WAVEfmt ', 8);
    bytes.writeUInt32LE(16, 16);
    bytes.writeUInt16LE(1, 20);
    bytes.writeUInt16LE(1, 22);
    bytes.writeUInt32LE(result.sampleRate, 24);
    bytes.writeUInt32LE(result.sampleRate * 2, 28);
    bytes.writeUInt16LE(2, 32);
    bytes.writeUInt16LE(16, 34);
    bytes.write('data', 36);
    bytes.writeUInt32LE(result.pcm.length * 2, 40);
    result.pcm.forEach((x, i) => bytes.writeInt16LE(Math.round(x * 32767), 44 + i * 2));
    writeFileSync(process.env.FIREFOX_AUDIO_OUTPUT, bytes);
  }
  const { pcm, ...metrics } = result;
  console.log(JSON.stringify({ ...metrics, sampleCount: pcm.length }));
  // Reproduce the user's typed-text -> Play path through the actual UI.
  await page.evaluate(() => (document.querySelector('details.paste').open = true));
  await page.locator('[data-testid="import-paste"]').fill('Hello Alice. Welcome to the garden.');
  await page.click('[data-testid="import-paste-button"]');
  await page.waitForSelector('[data-testid="import-summary"]');
  await page.waitForSelector('[data-testid="generate-preview"]');
  await page.evaluate(() => (document.querySelector('.advanced').open = true));
  await page.locator('input[type="number"]').fill('1.5');
  await page.select('.advanced select', 'webgpu-fp32');
  await page.click('[data-testid="generate-preview"]');
  await page.waitForSelector('[data-testid="tts-audio"]');
  const preview = await page.evaluate(async () => {
    const audio = document.querySelector('[data-testid="tts-audio"]');
    return {
      text: document.querySelector('[data-testid="current-text"]').textContent,
      diagnostics: document.querySelector('[data-testid="tts-diagnostics"]').textContent,
      bytes: Array.from(new Uint8Array(await (await fetch(audio.src)).arrayBuffer()))
    };
  });
  assert.match(preview.text, /Hello Alice\./);
  assert.match(preview.diagnostics, /backend webgpu/);
  if (process.env.FIREFOX_AUDIO_OUTPUT)
    writeFileSync(process.env.FIREFOX_AUDIO_OUTPUT + '.reviewed.wav', Buffer.from(preview.bytes));
  console.log(
    JSON.stringify({ reviewedText: preview.text, speed: 1.5, diagnostics: preview.diagnostics })
  );
  await page.click('[data-testid="convert"]');
  await page.waitForSelector('[data-testid="recording-state"][data-state="complete"]');
  const status = await page.evaluate(() => document.body.textContent);
  assert.match(status, /Engine: webgpu\/fp32/);
  assert.doesNotMatch(status, /normalized from|fell back to WASM/);
  console.log('PASS: Firefox GPU dispatches and typed-text recording; no CPU retry.');
} finally {
  await browser?.close();
  server.kill();
}

// Short, opt-in Firefox experiment. Adds no production behavior.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import puppeteer from 'puppeteer-core';
import { startStaticServer, waitForServer } from './tts-harness.mjs';
assert.ok(process.env.FIREFOX_EXECUTABLE && process.env.GPU_BENCH_OUTPUT);
const root = fileURLToPath(new URL('../', import.meta.url));
const server = startStaticServer(root, 4529);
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
  await waitForServer('http://127.0.0.1:4529');
  browser = await puppeteer.launch({
    browser: 'firefox',
    executablePath: process.env.FIREFOX_EXECUTABLE,
    headless: false,
    args: ['-no-remote'],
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
    r.url().startsWith('http://127.0.0.1:4529/') ? r.continue() : r.abort()
  );
  console.log('Browser ready; opening isolated benchmark page');
  await page.goto('http://127.0.0.1:4529/');
  console.log('Starting short model measurements');
  report.results = await page.evaluate(
    async ({ audioOnly, validation }) => {
      const worker = new Worker('/benchmark/lstm.js', { type: 'module' });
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
          worker.postMessage({ audioOnly, validation });
        });
      } finally {
        worker.terminate();
      }
    },
    {
      audioOnly: process.env.GPU_BENCH_LSTM_AUDIO === '1',
      validation: process.env.GPU_BENCH_LSTM_VALIDATION === '1'
    }
  );
  if (report.results.audio) {
    report.results.audioFiles = {};
    for (const [name, samples] of Object.entries(report.results.audio)) {
      const wav = Buffer.alloc(44 + samples.length * 2);
      wav.write('RIFF', 0);
      wav.writeUInt32LE(wav.length - 8, 4);
      wav.write('WAVEfmt ', 8);
      wav.writeUInt32LE(16, 16);
      wav.writeUInt16LE(1, 20);
      wav.writeUInt16LE(1, 22);
      wav.writeUInt32LE(24000, 24);
      wav.writeUInt32LE(48000, 28);
      wav.writeUInt16LE(2, 32);
      wav.writeUInt16LE(16, 34);
      wav.write('data', 36);
      wav.writeUInt32LE(samples.length * 2, 40);
      samples.forEach((v, i) =>
        wav.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), 44 + i * 2)
      );
      const path = join(dirname(process.env.GPU_BENCH_OUTPUT), 'lstm-' + name + '.wav');
      writeFileSync(path, wav);
      report.results.audioFiles[name] = path;
    }
    delete report.results.audio;
  }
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
      experiment: report.results.experiment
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

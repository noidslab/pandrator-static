// Six short syntheses, isolated workers, no CPU fallback or production changes.
import assert from 'node:assert/strict';
import { writeFileSync, createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { startStaticServer, waitForServer } from './tts-harness.mjs';
assert.ok(process.env.FIREFOX_EXECUTABLE && process.env.GPU_BENCH_OUTPUT);
const root = fileURLToPath(new URL('../', import.meta.url));
const server = startStaticServer(root, 4524);
let browser;
const report = { at: new Date().toISOString(), results: [], diagnostics: [] };
try {
  await waitForServer('http://127.0.0.1:4524');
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
    if (report.diagnostics.length < 15 && ['error', 'warn'].includes(message.type())) {
      report.diagnostics.push(message.text().slice(0, 2500));
    }
  });
  await page.setRequestInterception(true);
  page.on('request', (request) =>
    request.url().startsWith('http://127.0.0.1:4524/') ? request.continue() : request.abort()
  );
  await page.goto('http://127.0.0.1:4524/');
  for (const dtype of (process.env.GPU_BENCH_DTYPES ?? 'fp32,q8').split(',')) {
    assert.ok(['fp32', 'q8', 'fp16', 'fp32-nhwc', 'fp16-mixed'].includes(dtype));
    const result = await page.evaluate(
      (dtype) =>
        new Promise((resolve) => {
          const worker = new Worker('/benchmark/worker.js', { type: 'module' });
          const samples = [];
          let audio = null;
          const finish = (error) => {
            clearTimeout(timer);
            worker.terminate();
            resolve({ dtype, samples, error, audio });
          };
          const timer = setTimeout(() => finish('90 second limit reached'), 90_000);
          worker.onerror = (event) => finish(event.message);
          worker.onmessage = ({ data }) => {
            if (data.done || data.error) finish(data.error ?? null);
            else if (data.audio) {
              const bytes = new Uint8Array(data.audio);
              let binary = '';
              for (let offset = 0; offset < bytes.length; offset += 16384) {
                binary += String.fromCharCode(...bytes.subarray(offset, offset + 16384));
              }
              audio = btoa(binary);
            } else samples.push(data);
          };
          worker.postMessage({
            dtype,
            text: 'The rain had stopped by morning. A narrow path led through the garden, where the birds were already singing and the windows shone in the sun.'
          });
        }),
      dtype
    );
    if (result.audio) {
      const pcm = Buffer.from(result.audio, 'base64');
      const header = Buffer.alloc(44);
      header.write('RIFF', 0);
      header.writeUInt32LE(36 + pcm.length, 4);
      header.write('WAVEfmt ', 8);
      header.writeUInt32LE(16, 16);
      header.writeUInt16LE(3, 20);
      header.writeUInt16LE(1, 22);
      header.writeUInt32LE(24000, 24);
      header.writeUInt32LE(96000, 28);
      header.writeUInt16LE(4, 32);
      header.writeUInt16LE(32, 34);
      header.write('data', 36);
      header.writeUInt32LE(pcm.length, 40);
      writeFileSync(
        path.join(path.dirname(process.env.GPU_BENCH_OUTPUT), `${dtype}.wav`),
        Buffer.concat([header, pcm])
      );
    }
    delete result.audio;
    const file =
      dtype === 'fp16-mixed'
        ? 'benchmark/models/kokoro/onnx/model_fp16.onnx'
        : `models/kokoro/onnx/${dtype === 'q8' ? 'model_quantized.onnx' : dtype === 'fp16' ? 'model_fp16.onnx' : 'model_compact.onnx'}`;
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(path.join(root, 'dist', file))) hash.update(chunk);
    result.weightsSha256 = hash.digest('hex');
    report.results.push(result);
    console.log(JSON.stringify(result));
  }
} finally {
  writeFileSync(process.env.GPU_BENCH_OUTPUT, JSON.stringify(report, null, 2));
  await browser?.close();
  server.kill();
}

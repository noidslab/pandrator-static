#!/usr/bin/env node
/**
 * Exercise the production TTS worker with real models and observe WebGPU
 * calls, rather than trusting the worker's requested-backend label.
 * TTS_CDP_ENDPOINT attaches to an isolated hardware-capable browser.
 * TTS_ORIGIN uses an already running production static server.
 * A software adapter or silent WASM fallback fails the hardware check.
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import {
  assertRealAudio,
  requireBuiltDist,
  runPreviewOnce,
  startStaticServer,
  waitForServer
} from './tts-harness.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.TTS_REAL_PORT ?? 4518);
const origin = process.env.TTS_ORIGIN ?? `http://127.0.0.1:${port}`;
const endpoint = process.env.TTS_CDP_ENDPOINT;

// This instrumentation lives only in the test wrapper. It forwards the real
// browser calls unchanged. The test prepends it to the production worker
// response; the worker's URL and application code stay intact.
function instrumentGpu() {
  const audit = {
    adapters: [],
    devices: 0,
    dispatches: 0,
    submissions: 0,
    errors: [],
    deviceLosses: []
  };
  globalThis.__gpuAudit = audit;
  if (!globalThis.GPU) return;
  const requestAdapter = globalThis.GPU.prototype.requestAdapter;
  globalThis.GPU.prototype.requestAdapter = async function (...args) {
    const adapter = await requestAdapter.apply(this, args);
    if (adapter) {
      const info = adapter.info;
      audit.adapters.push({
        vendor: info?.vendor,
        architecture: info?.architecture,
        device: info?.device,
        description: info?.description,
        isFallbackAdapter: info?.isFallbackAdapter ?? adapter.isFallbackAdapter ?? null
      });
    }
    return adapter;
  };
  const requestDevice = globalThis.GPUAdapter.prototype.requestDevice;
  globalThis.GPUAdapter.prototype.requestDevice = async function (...args) {
    const device = await requestDevice.apply(this, args);
    audit.devices += 1;
    device.addEventListener('uncapturederror', (event) => audit.errors.push(event.error.message));
    void device.lost.then((info) =>
      audit.deviceLosses.push({ reason: info.reason, message: info.message })
    );
    return device;
  };
  for (const name of ['dispatchWorkgroups', 'dispatchWorkgroupsIndirect']) {
    const original = globalThis.GPUComputePassEncoder.prototype[name];
    globalThis.GPUComputePassEncoder.prototype[name] = function (...args) {
      audit.dispatches += 1;
      return original.apply(this, args);
    };
  }
  const submit = globalThis.GPUQueue.prototype.submit;
  globalThis.GPUQueue.prototype.submit = function (...args) {
    audit.submissions += 1;
    return submit.apply(this, args);
  };
}

async function runWorker(page, device, workerUrl) {
  const prefix = `(${instrumentGpu.toString()})();
    const auditSend = self.postMessage.bind(self);
    self.postMessage = (message, ...rest) => {
      if (message.type === 'synth-result' || message.type === 'synth-error') {
        auditSend({type: 'gpu-audit', audit: globalThis.__gpuAudit});
      }
      return auditSend(message, ...rest);
    };`;
  const instrument = async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      body: `${prefix}\n${await response.text()}\nauditSend({type: 'test-ready'});`
    });
  };
  await page.route(workerUrl, instrument);
  return page
    .evaluate(
      async ({ device, workerUrl }) => {
        const worker = new Worker(workerUrl, { type: 'module' });
        let audit;
        try {
          return await new Promise((resolve, reject) => {
            const timeout = setTimeout(() => reject(new Error('synthesis timed out')), 600_000);
            worker.onerror = (event) => {
              clearTimeout(timeout);
              reject(new Error(event.message));
            };
            worker.onmessage = ({ data }) => {
              if (data.type === 'test-ready') {
                worker.postMessage({
                  type: 'synthesize',
                  requestId: 'gpu-verification',
                  projectId: 'verification',
                  runToken: 'verification',
                  voice: 'af_heart',
                  preferDevice: device,
                  text: 'This is a real speech synthesis test. The browser should use the selected processor.'
                });
              } else if (data.type === 'gpu-audit') {
                audit = data.audit;
              } else if (data.type === 'synth-error') {
                clearTimeout(timeout);
                reject(new Error(JSON.stringify({ error: data, audit })));
              } else if (data.type === 'synth-result') {
                clearTimeout(timeout);
                const { pcm, ...facts } = data.result;
                let sum = 0;
                let peak = 0;
                let finite = true;
                for (const value of pcm) {
                  finite &&= Number.isFinite(value);
                  sum += value * value;
                  peak = Math.max(peak, Math.abs(value));
                }
                resolve({
                  ...facts,
                  duration: pcm.length / facts.sampleRate,
                  peak,
                  rms: Math.sqrt(sum / pcm.length),
                  finite,
                  audit
                });
              }
            };
          });
        } finally {
          worker.terminate();
        }
      },
      { device, workerUrl }
    )
    .finally(() => page.unroute(workerUrl, instrument));
}

async function main() {
  requireBuiltDist(root);
  const server = process.env.TTS_ORIGIN ? null : startStaticServer(root, port);
  let browser;
  let context;
  try {
    await waitForServer(origin);
    browser = endpoint ? await chromium.connectOverCDP(endpoint) : await chromium.launch();
    context = await browser.newContext({ serviceWorkers: 'block' });
    const page = await context.newPage();
    page.on('console', (message) => {
      if (message.type() === 'error') console.error(`[browser] ${message.text()}`);
    });
    await page.goto(origin);
    const shell = await page.evaluate(async () => {
      const assets = await (await fetch('./precache-manifest.json')).json();
      return {
        worker: assets.find((asset) => /\/tts\.worker-[^/]+\.js$/.test(asset)),
        isolated: crossOriginIsolated,
        userAgent: navigator.userAgent
      };
    });
    assert.ok(shell.worker, 'production TTS worker missing');
    assert.ok(shell.isolated, 'serve with --cross-origin-isolated');
    console.log(JSON.stringify({ browser: browser.version(), ...shell }));
    const workerUrl = new URL(shell.worker, `${origin}/`).href;
    for (const device of ['webgpu', 'wasm']) {
      const result = await runWorker(page, device, workerUrl);
      console.log(JSON.stringify({ requested: device, ...result }));
      assert.equal(result.backend, device, `expected ${device}; fallback is not a GPU pass`);
      assert.ok(result.finite && result.duration >= 0.5 && result.peak >= 0.01 && result.rms > 0);
      assert.deepEqual(result.audit.errors, [], 'uncaptured WebGPU errors');
      assert.deepEqual(result.audit.deviceLosses, [], 'WebGPU device lost');
      if (device === 'webgpu') {
        assert.ok(
          result.audit.devices > 0 && result.audit.dispatches > 0 && result.audit.submissions > 0,
          'no actual GPU compute was observed'
        );
        assert.ok(result.audit.adapters.length > 0);
        for (const adapter of result.audit.adapters) {
          assert.equal(adapter.isFallbackAdapter, false, 'hardware adapter must be verified');
          assert.doesNotMatch(JSON.stringify(adapter), /swiftshader|llvmpipe|software|lavapipe/i);
        }
      } else {
        assert.equal(result.audit.devices, 0, 'forced WASM requested a GPU device');
        assert.equal(result.audit.dispatches, 0, 'forced WASM dispatched GPU compute');
      }
    }
    // A failed FP32 session must recover in the actual UI client, even when
    // the error has no "[webgpu]" marker. Damage only the GPU model response;
    // all WASM weights and inference remain real.
    let failedGpuLoads = 0;
    await page.route('**/onnx/model_compact.onnx*', async (route) => {
      if (route.request().method() === 'HEAD') return route.continue();
      failedGpuLoads += 1;
      return route.fulfill({
        status: 200,
        contentType: 'application/octet-stream',
        body: Buffer.from('invalid ONNX for fallback verification')
      });
    });
    await page.goto(`${origin}/`);
    await page.getByText('Paste text instead', { exact: true }).click();
    await page
      .getByTestId('import-paste')
      .fill(
        'This is a real speech synthesis test. The browser should recover from a failed GPU session.'
      );
    await page.getByTestId('import-paste-button').click();
    await page.getByTestId('import-summary').waitFor({ state: 'attached', timeout: 120_000 });
    // Fail promptly on a surfaced error instead of waiting for the audio timeout.
    const failure = page
      .getByTestId('tts-error')
      .waitFor({ timeout: 180_000 })
      .then(async () => {
        throw new Error(`UI fallback failed: ${await page.getByTestId('tts-error').textContent()}`);
      });
    const recovered = await Promise.race([runPreviewOnce(page), failure]);
    assertRealAudio(recovered);
    assert.equal(recovered.parsed.backend, 'wasm');
    assert.match(await page.getByTestId('tts-fallback').textContent(), /WebGPU failed/);
    console.log(
      JSON.stringify({
        case: 'failed-webgpu-session-recovery',
        ...recovered.parsed,
        wav: recovered.wav
      })
    );
    const subsequent = await runPreviewOnce(page, recovered.src);
    assertRealAudio(subsequent);
    assert.equal(subsequent.parsed.backend, 'wasm');
    assert.equal(failedGpuLoads, 1, 'later requests must not retry the broken GPU session');
    console.log(
      'PASS: real hardware WebGPU compute, forced WASM, and UI fallback recovery verified.'
    );
  } finally {
    await context?.close();
    await browser?.close();
    server?.kill('SIGTERM');
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

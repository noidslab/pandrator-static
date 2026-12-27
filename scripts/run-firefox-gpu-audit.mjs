/** Small Windows Firefox GPU audit: four short requests, actual dispatches and
 * OS per-process GPU-engine counters. No book import, export or CPU retry.
 * Set FIREFOX_EXECUTABLE and GPU_AUDIT_OUTPUT (directory outside the repo).
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { startStaticServer, waitForServer } from './tts-harness.mjs';

assert.equal(process.platform, 'win32', 'Run with native Windows Node for GPU Engine counters.');
assert.ok(process.env.FIREFOX_EXECUTABLE && process.env.GPU_AUDIT_OUTPUT);
const output = process.env.GPU_AUDIT_OUTPUT;
mkdirSync(output, { recursive: true });
const root = fileURLToPath(new URL('../', import.meta.url));
const server = startStaticServer(root, 4523);
let browser, sampler;
const report = { startedAt: new Date().toISOString(), requests: [], errors: [] };
const counterPath = path.join(output, 'counters.jsonl');
writeFileSync(counterPath, '');
try {
  await waitForServer('http://127.0.0.1:4523');
  browser = await puppeteer.launch({
    browser: 'firefox',
    executablePath: process.env.FIREFOX_EXECUTABLE,
    headless: false,
    args: ['-no-remote'],
    extraPrefsFirefox: { 'dom.webgpu.enabled': true, 'dom.webgpu.workers.enabled': true }
  });
  report.browser = await browser.version();
  report.rootPid = browser.process().pid;
  const page = await browser.newPage();
  page.setDefaultTimeout(90_000);
  await page.goto('http://127.0.0.1:4523');
  page.on('pageerror', (e) => report.errors.push(String(e)));
  // Filter by descendants of THIS test browser; other apps never count as ours.
  const counterScript = `
$ErrorActionPreference = 'Stop'
Get-Counter '\\GPU Engine(*)\\Utilization Percentage' -SampleInterval 1 -MaxSamples 80 | ForEach-Object {
  $all = Get-CimInstance Win32_Process
  $ids = @(${report.rootPid})
  do { $next = @($all | Where-Object { $_.ParentProcessId -in $ids -and $_.ProcessId -notin $ids } | ForEach-Object { $_.ProcessId }); $ids += $next } while ($next.Count -gt 0)
  $engines = @($_.CounterSamples | Where-Object { $_.InstanceName -match '^pid_(\\d+)_' -and [int]$Matches[1] -in $ids } | ForEach-Object { @{name=$_.InstanceName; percent=$_.CookedValue} })
  @{at=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); pids=$ids; engines=$engines} | ConvertTo-Json -Compress -Depth 4 | Add-Content -Encoding UTF8 '${counterPath.replaceAll("'", "''")}'
}`;
  sampler = spawn('powershell.exe', ['-NoProfile', '-Command', counterScript], {
    stdio: ['ignore', 'ignore', 'pipe']
  });
  let counterErrors = '';
  sampler.stderr.on('data', (chunk) => {
    counterErrors += chunk;
  });
  await page.evaluate(async () => {
    const urls = await (await fetch('precache-manifest.json')).json();
    const url = new URL(
      urls.find((u) => /tts.worker.*js$/.test(u)),
      location.href
    ).href;
    function instrument() {
      let dispatches = 0,
        submissions = 0;
      let adapter = null;
      const errors = [];
      const dispatch = GPUComputePassEncoder.prototype.dispatchWorkgroups;
      GPUComputePassEncoder.prototype.dispatchWorkgroups = function (...args) {
        dispatches++;
        return dispatch.apply(this, args);
      };
      const submit = GPUQueue.prototype.submit;
      GPUQueue.prototype.submit = function (...args) {
        submissions++;
        return submit.apply(this, args);
      };
      const request = GPUAdapter.prototype.requestDevice;
      GPUAdapter.prototype.requestDevice = async function (...args) {
        adapter = {
          vendor: this.info.vendor,
          architecture: this.info.architecture,
          device: this.info.device,
          description: this.info.description,
          fallback: this.isFallbackAdapter
        };
        const device = await request.apply(this, args);
        device.addEventListener('uncapturederror', (e) => errors.push(e.error.message));
        return device;
      };
      const send = self.postMessage.bind(self);
      self.postMessage = (message, ...args) => {
        send({ ...message, audit: { dispatches, submissions, adapter, errors } }, ...args);
        if (message.type === 'synth-result') {
          dispatches = 0;
          submissions = 0;
        }
      };
    }
    const blob = URL.createObjectURL(
      new Blob(
        [
          `(${instrument.toString()})();await import(${JSON.stringify(url)});self.postMessage({type:'ready'});`
        ],
        { type: 'text/javascript' }
      )
    );
    window.auditWorker = new Worker(blob, { type: 'module' });
    await new Promise((resolve, reject) => {
      window.auditWorker.onmessage = ({ data }) => {
        if (data.type === 'ready') resolve();
      };
      window.auditWorker.onerror = (e) => reject(new Error(e.message));
    });
    URL.revokeObjectURL(blob);
  });
  report.idleStarted = Date.now();
  await new Promise((resolve) => setTimeout(resolve, 2500));
  const text =
    'The rain had stopped by morning. A narrow path led through the garden, where the birds were already singing and the windows shone in the sun.';
  for (let i = 0; i < 4; i++) {
    const started = Date.now();
    const result = await page.evaluate(
      ({ text, i }) =>
        new Promise((resolve, reject) => {
          window.auditWorker.onmessage = ({ data }) => {
            if (data.type === 'synth-error') reject(new Error(data.error));
            if (data.type === 'synth-result') {
              const { pcm, ...facts } = data.result;
              resolve({ ...facts, sampleCount: pcm.length, audit: data.audit });
            }
          };
          window.auditWorker.postMessage({
            type: 'synthesize',
            requestId: String(i),
            projectId: 'gpu-audit',
            runToken: 'short',
            text,
            voice: 'af_heart',
            speed: 1,
            preferDevice: 'webgpu'
          });
        }),
      { text, i }
    );
    assert.equal(result.backend, 'webgpu');
    assert.ok(result.audit.dispatches > 0 && result.audit.submissions > 0);
    assert.deepEqual(result.audit.errors, []);
    assert.ok(result.maxAbsSample > 0.01 && result.maxAbsSample <= 1);
    report.requests.push({ index: i, started, finished: Date.now(), ...result });
    console.log(JSON.stringify(report.requests.at(-1)));
  }
  report.idleAfterStarted = Date.now();
  await new Promise((resolve) => setTimeout(resolve, 2500));
  report.counterErrors = counterErrors;
  report.ok = true;
} catch (error) {
  report.error = String(error.stack ?? error);
  throw error;
} finally {
  sampler?.kill();
  await browser?.close();
  server.kill();
  report.finishedAt = new Date().toISOString();
  if (existsSync(counterPath))
    report.counters = readFileSync(counterPath, 'utf8')
      .replaceAll('\ufeff', '')
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((s) => JSON.parse(s));
  writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
}

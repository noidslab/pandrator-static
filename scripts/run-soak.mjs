#!/usr/bin/env node
/**
 * `npm run test:soak` — explicitly requested long inference/export tests
 * with saved measurements (static-pandrator §8).
 *
 * Leg 1 (inference): sustained real TTS synthesis in the production build
 * for SOAK_MINUTES (default 60) of wall-clock time, sampling per-run
 * synthesis/engine timing, decoded-WAV peak (every run must be genuinely
 * audible — no mock audio), and JS heap after each run.
 *
 * Leg 2 (export): the M08.15 export soak (EXPORT_SOAK=1,
 * tests/integration/export-soak.test.ts) unless SOAK_SKIP_EXPORT=1.
 *
 * Measurements are written to review-notes/soak/tts-soak-<timestamp>.json.
 *
 * Environment:
 *   SOAK_MINUTES      wall-clock minutes of inference soak (default 60)
 *   SOAK_PORT         static server port (default 4518)
 *   SOAK_SKIP_EXPORT  set to 1 to skip the export soak leg
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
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
const REPO_ROOT = WEB_ROOT;
const PORT = Number(process.env['SOAK_PORT'] ?? 4518);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const MINUTES = Number(process.env['SOAK_MINUTES'] ?? 60);
const SKIP_EXPORT = process.env['SOAK_SKIP_EXPORT'] === '1';
const FIXTURE = path.join(WEB_ROOT, 'tests', 'fixtures', 'generated', 'ordinary-chapters.epub');

function log(message) {
  console.log(`[soak] ${message}`);
}

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)];
}

async function inferenceSoak(browser) {
  const page = await browser.newPage();
  page.setDefaultTimeout(600_000);
  await importFixture(page, ORIGIN, FIXTURE);

  const deadline = Date.now() + MINUTES * 60_000;
  const runs = [];
  let previousSrc = null;
  while (Date.now() < deadline || runs.length === 0) {
    const run = await runPreviewOnce(page, previousSrc);
    assertRealAudio(run); // every cycle must be real, audible audio
    previousSrc = run.src;
    runs.push({
      iteration: runs.length + 1,
      timestamp: new Date().toISOString(),
      backend: run.parsed.backend,
      engineLoadMs: run.parsed.engineLoadMs,
      synthesisMs: run.parsed.synthesisMs,
      durationSeconds: Number(run.wav.durationSeconds.toFixed(3)),
      peak: Number(run.wav.peak.toFixed(4)),
      heapUsedBytes: run.heapUsedBytes,
      elapsedMs: run.elapsedMs
    });
    const heap = run.heapUsedBytes ? `${Math.round(run.heapUsedBytes / 1048576)} MiB` : 'n/a';
    log(
      `run ${runs.length}: backend=${run.parsed.backend} synthesis=${run.parsed.synthesisMs}ms ` +
        `audio=${run.wav.durationSeconds.toFixed(2)}s peak=${run.wav.peak.toFixed(3)} heap=${heap}`
    );
  }
  await page.close();
  return runs;
}

function exportSoak() {
  log('starting M08.15 export soak (EXPORT_SOAK=1)…');
  const startedAt = Date.now();
  const result = spawnSync(
    process.platform === 'win32' ? 'npx.cmd' : 'npx',
    [
      'vitest',
      'run',
      '--config',
      'vitest.integration.config.ts',
      'tests/integration/export-soak.test.ts'
    ],
    {
      cwd: WEB_ROOT,
      env: { ...process.env, EXPORT_SOAK: '1' },
      stdio: ['ignore', 'inherit', 'inherit']
    }
  );
  return { ok: result.status === 0, status: result.status, elapsedMs: Date.now() - startedAt };
}

async function main() {
  requireBuiltDist(WEB_ROOT);
  requireFixture(FIXTURE);
  log(
    `inference soak: ${MINUTES} min, export soak: ${SKIP_EXPORT ? 'skipped' : 'enabled'} ` +
      `(SOAK_MINUTES=${MINUTES} SOAK_SKIP_EXPORT=${process.env['SOAK_SKIP_EXPORT'] ?? ''})`
  );

  const server = startStaticServer(WEB_ROOT, PORT);
  let browser = null;
  const report = {
    startedAt: new Date().toISOString(),
    minutes: MINUTES,
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    inference: null,
    export: null
  };
  try {
    await waitForServer(ORIGIN);
    browser = await chromium.launch();
    const runs = await inferenceSoak(browser);

    const synthesisTimes = runs.map((run) => run.synthesisMs).filter((value) => value >= 0);
    const heaps = runs.map((run) => run.heapUsedBytes).filter((value) => typeof value === 'number');
    const heapFirst = heaps[0] ?? null;
    const heapLast = heaps[heaps.length - 1] ?? null;
    report.inference = {
      runs: runs.length,
      totalAudioSeconds: Number(
        runs.reduce((total, run) => total + run.durationSeconds, 0).toFixed(1)
      ),
      backend: runs[0]?.backend ?? null,
      synthesisMs: {
        median: percentile(synthesisTimes, 50),
        p95: percentile(synthesisTimes, 95),
        max: Math.max(...synthesisTimes)
      },
      heapUsedBytes: {
        first: heapFirst,
        last: heapLast,
        growthRatio: heapFirst && heapLast ? Number((heapLast / heapFirst).toFixed(3)) : null
      },
      samples: runs
    };

    if (!SKIP_EXPORT) {
      report.export = exportSoak();
      if (!report.export.ok) {
        throw new Error(`Export soak failed with status ${report.export.status}`);
      }
    }
    report.finishedAt = new Date().toISOString();
    report.ok = true;

    const outDir = path.join(REPO_ROOT, 'review-notes', 'soak');
    mkdirSync(outDir, { recursive: true });
    const stamp = report.startedAt.replaceAll(':', '').replaceAll(/[-.]/g, '');
    const outFile = path.join(outDir, `tts-soak-${stamp}.json`);
    writeFileSync(outFile, JSON.stringify(report, null, 2));
    log(`PASS — measurements saved to ${path.relative(REPO_ROOT, outFile)}`);
    log(
      `inference: ${report.inference.runs} runs, ` +
        `${report.inference.totalAudioSeconds}s audio, ` +
        `median synthesis ${report.inference.synthesisMs.median}ms, ` +
        `heap growth x${report.inference.heapUsedBytes.growthRatio ?? 'n/a'}`
    );
    if (report.export) log(`export soak: ${report.export.elapsedMs}ms`);
  } catch (error) {
    report.ok = false;
    report.error = error instanceof Error ? error.message : String(error);
    const outDir = path.join(REPO_ROOT, 'review-notes', 'soak');
    mkdirSync(outDir, { recursive: true });
    const stamp = new Date().toISOString().replaceAll(':', '').replaceAll(/[-.]/g, '');
    writeFileSync(path.join(outDir, `tts-soak-${stamp}.json`), JSON.stringify(report, null, 2));
    throw error;
  } finally {
    if (browser) await browser.close();
    server.kill('SIGTERM');
  }
}

main().catch((error) => {
  console.error(`[soak] FAIL: ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
  setTimeout(() => process.exit(1), 500);
});

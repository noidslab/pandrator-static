#!/usr/bin/env node
/**
 * `npm run test:realbook` — the V1 real-book qualification run (M10.2,
 * M10.3, M10.4 chapter files, G14).
 *
 * Drives the production static build end to end over a complete
 * public-domain EPUB: import → review boundary pass → generation (with
 * automatic resume whenever the run is interrupted) → MP3 book export →
 * per-chapter MP3 exports, recording measurements as it goes.
 *
 * Evidence written to `review-notes/soak/`:
 *   - realbook-<stamp>.json   incremental report (rewritten every sample,
 *                             so an interrupted run still leaves its
 *                             partial measurements on disk)
 *   - realbook/*.mp3          exported book + chapter files
 *
 * The browser profile is persistent (`review-notes/soak/realbook-profile/`)
 * so restarting this script resumes the same project (G07) instead of
 * importing a duplicate.
 *
 * Environment:
 *   REALBOOK_EPUB    book to run (default tests/fixtures/real/the-strange-case-of-dr-jekyll-and-mr-hyde.epub)
 *   REALBOOK_PORT    static server port (default 4519)
 *   REALBOOK_SKIP_EXPORT=1   stop after generation completes
 *
 * Book provenance (default): Project Gutenberg ebook #43, "The Strange Case
 * of Dr. Jekyll and Mr. Hyde" by Robert Louis Stevenson (1886, public domain
 * in the USA), fetched from https://www.gutenberg.org/ebooks/43.epub.images —
 * see the SHA-256 recorded in the report. Measured 139,209 narrative
 * characters with the native extractor (≈2.7 h of resulting audio at the
 * recorded per-character speech ratio of the reference machine).
 */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import {
  requireBuiltDist,
  requireFixture,
  startStaticServer,
  waitForServer
} from './tts-harness.mjs';

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = WEB_ROOT;
const PORT = Number(process.env['REALBOOK_PORT'] ?? 4519);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const SAMPLE_MS = 20_000;
const STALL_MS = 30 * 60_000;
const SKIP_EXPORT = process.env['REALBOOK_SKIP_EXPORT'] === '1';
const BOOK = path.resolve(
  WEB_ROOT,
  process.env['REALBOOK_EPUB'] ??
    path.join('tests', 'fixtures', 'real', 'the-strange-case-of-dr-jekyll-and-mr-hyde.epub')
);
const BOOK_URL = 'https://www.gutenberg.org/ebooks/43.epub.images';
const PROFILE_DIR = path.join(REPO_ROOT, 'review-notes', 'soak', 'realbook-profile');
const OUT_DIR = path.join(REPO_ROOT, 'review-notes', 'soak');
const EXPORT_DIR = path.join(OUT_DIR, 'realbook');

function log(message) {
  const line = `[realbook] ${message}`;
  console.log(line);
}

/**
 * A hard kill (SIGKILL, machine restart) can leave the previous Chromium
 * alive with this profile — it would keep holding the generation lock and
 * block every resume. Sweep any process still attached to the profile dir.
 */
function sweepStaleBrowser() {
  const result = spawnSync('ps', ['-eo', 'pid,args'], { encoding: 'utf8' });
  if (result.status !== 0) return;
  for (const line of String(result.stdout ?? '').split('\n')) {
    if (!line.includes(PROFILE_DIR)) continue;
    if (!/chrome|chromium/i.test(line)) continue;
    const pid = Number(line.trim().split(/\s+/)[0]);
    if (Number.isInteger(pid) && pid > 1 && pid !== process.pid) {
      try {
        process.kill(pid, 'SIGKILL');
        log(`swept stale browser process ${pid}`);
      } catch {
        // already gone
      }
    }
  }
}

let shutdownContext = null;
let shutdownServer = null;
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    log(`${signal} received — closing browser and saving report`);
    saveReport();
    void (async () => {
      if (shutdownContext) await shutdownContext.close().catch(() => {});
      if (shutdownServer) shutdownServer.kill('SIGTERM');
      process.exit(130);
    })();
  });
}

const startedAt = new Date();
const stamp = startedAt.toISOString().replaceAll(':', '').replaceAll(/[-.]/g, '');
const REPORT_PATH = path.join(OUT_DIR, `realbook-${stamp}.json`);

const report = {
  startedAt: startedAt.toISOString(),
  finishedAt: null,
  ok: false,
  error: null,
  environment: {
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    browser: null,
    crossOriginIsolated: null,
    sampleRateHz: 24000
  },
  book: {
    file: path.relative(WEB_ROOT, BOOK),
    sha256: createHash('sha256').update(readFileSync(BOOK)).digest('hex'),
    sourceUrl: BOOK_URL,
    license: 'Public domain (Project Gutenberg, USA)',
    import: null
  },
  model: null,
  inference: {
    backend: null,
    voice: null,
    takeMeta: null,
    finalState: null,
    segments: { completed: 0, total: 0 },
    completedSamples: 0,
    audioSeconds: 0,
    wallSeconds: 0
  },
  milestones: {
    audio60MinutesAt: null,
    wall60MinutesAt: null
  },
  memory: {
    budgetMiB: {
      note: 'Reference machine: 2-core ARM, 11.65 GiB RAM. Budget stated before the soak.',
      jsHeapSteadyMaxMiB: 512,
      browserTreeRssMaxMiB: 4096,
      driverRssMaxMiB: 512
    },
    heapFirstMiB: null,
    heapLastMiB: null,
    heapMaxMiB: null,
    browserRssMaxMiB: null,
    driverRssMaxMiB: null,
    blindSpot:
      'JS heap only: Chromium exposes no WASM/ORT or GPU memory figure to the page, ' +
      'so this run cannot prove native allocator release (recorded per M10.5). ' +
      'Process-tree RSS from `ps` covers the whole browser but not its GPU/driver side.'
  },
  export: { book: null, chapters: [], ready: false },
  incidents: [],
  samples: []
};

function saveReport() {
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2));
}

function incident(kind, detail) {
  const entry = { at: new Date().toISOString(), kind, detail: String(detail).slice(0, 400) };
  report.incidents.push(entry);
  log(`incident: ${kind} — ${entry.detail}`);
  saveReport();
}

function slug(text) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

/** Read generation state from the DOM plus durable job/heap samples. */
async function readState(page) {
  return page.evaluate(async () => {
    const status = document.querySelector('[data-testid="recording-state"]');

    // Durable job record: the DOM hint only refreshes when the run ends, so
    // the authoritative completedSamples counter is read from IndexedDB.
    let job = null;
    try {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open('pandrator');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const records = await new Promise((resolve, reject) => {
        const tx = db.transaction('jobs', 'readonly');
        const request = tx.objectStore('jobs').getAll();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      db.close();
      if (Array.isArray(records) && records.length > 0) {
        job = records.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))[0];
      }
    } catch {
      job = null;
    }

    return {
      state: status?.dataset.state ?? null,
      completed: job?.progress?.completed ?? null,
      total: job?.progress?.total ?? null,
      durableState: job?.state ?? null,
      ready: job?.progress?.completed ?? null,
      samples: job?.progress?.completedSamples ?? null,
      heapUsedMiB: performance.memory?.usedJSHeapSize
        ? Math.round(performance.memory.usedJSHeapSize / 1048576)
        : null
    };
  });
}

/** Press Play, which records whatever is missing. False when it already plays. */
async function startConverting(page) {
  const button = page.getByTestId('convert');
  if ((await button.count()) === 0) return false;
  await button.click();
  return true;
}

/** Resident memory of the persistent-profile browser tree + this driver. */
function sampleRss() {
  const result = spawnSync('ps', ['-eo', 'pid,args,rss'], { encoding: 'utf8' });
  let browserMiB = null;
  if (result.status === 0) {
    let totalKb = 0;
    let found = false;
    for (const line of String(result.stdout ?? '').split('\n')) {
      if (!line.includes(PROFILE_DIR) || !/chrome|chromium/i.test(line)) continue;
      const rss = Number(line.trim().split(/\s+/).at(-1));
      if (Number.isFinite(rss) && rss > 0) {
        totalKb += rss;
        found = true;
      }
    }
    if (found) browserMiB = Math.round(totalKb / 1024);
  }
  let driverMiB = null;
  const self = spawnSync('ps', ['-o', 'rss=', '-p', String(process.pid)], { encoding: 'utf8' });
  const selfRss = Number(String(self.stdout ?? '').trim());
  if (Number.isFinite(selfRss) && selfRss > 0) driverMiB = Math.round(selfRss / 1024);
  return { browserMiB, driverMiB };
}

async function openBookScreen(page) {
  await page.goto(`${ORIGIN}/`);
  await page.getByTestId('play').waitFor({ timeout: 60_000 });
}

/** Choose what to save, press Save, and keep the download. */
async function saveAudio(page, option, filePath) {
  await page.getByLabel('What to save').selectOption({ index: option });
  const downloading = page.waitForEvent('download', { timeout: 1_800_000 });
  await page.getByTestId('save').click();
  await (await downloading).saveAs(filePath);
  return { file: path.relative(REPO_ROOT, filePath), bytes: statSync(filePath).size };
}

async function main() {
  writeFileSync('/tmp/realbook.pid', `${process.pid}\n`);
  requireBuiltDist(WEB_ROOT);
  requireFixture(BOOK);
  mkdirSync(EXPORT_DIR, { recursive: true });
  saveReport();

  const server = startStaticServer(WEB_ROOT, PORT);
  shutdownServer = server;
  let context = null;
  try {
    await waitForServer(ORIGIN);
    sweepStaleBrowser();
    // Persistent profile: a restarted run must reopen the SAME project (G07).
    context = await chromium.launchPersistentContext(PROFILE_DIR, { headless: true });
    shutdownContext = context;
    const pages = context.pages();
    const page = pages.length > 0 ? pages[0] : await context.newPage();
    page.setDefaultTimeout(120_000);

    const browserVersion = await browserVersionOf(context, page);
    report.environment.browser = browserVersion;

    // --- Import (or reopen) ------------------------------------------------
    await page.goto(`${ORIGIN}/`);
    const start = page.getByTestId('import-file');
    await start.or(page.getByTestId('play')).waitFor({ timeout: 60_000 });
    report.environment.crossOriginIsolated = await page.evaluate(() => crossOriginIsolated);

    if ((await start.count()) === 0) {
      log('the book of the earlier run is still open — going on with it');
    } else {
      log(`importing ${path.basename(BOOK)} …`);
      await page.getByTestId('import-file').setInputFiles(BOOK);
      await page.getByTestId('import-summary').waitFor({ state: 'attached', timeout: 600_000 });
      report.book.import = {
        chapters: await page.getByTestId('import-chapters').textContent(),
        segments: await page.getByTestId('import-segments').textContent(),
        chars: await page.getByTestId('import-chars').textContent()
      };
      log(`imported: ${JSON.stringify(report.book.import)}`);
      saveReport();
    }

    // --- Model identity (staged manifest) ---------------------------------
    report.model = await page.evaluate(async () => {
      const base = './';
      const response = await fetch(`${base}models/kokoro/MANIFEST.json`);
      if (!response.ok) return null;
      const manifest = await response.json();
      return {
        modelRepo: manifest.modelRepo,
        revision: manifest.revision,
        kokoroJs: manifest.kokoroJs,
        onnxruntimeWeb: manifest.onnxruntimeWeb
      };
    });
    saveReport();

    // --- Generation --------------------------------------------------------
    await openBookScreen(page);
    await startConverting(page);

    let lastProgressAt = Date.now();
    let lastSamples = -1;
    let lastForcedReloads = 0;
    for (;;) {
      await page.waitForTimeout(SAMPLE_MS);
      let state;
      try {
        state = await readState(page);
      } catch (error) {
        incident('read-failed', error);
        await openBookScreen(page).catch((navError) => incident('nav-failed', navError));
        continue;
      }

      const now = Date.now();
      const audioSeconds =
        state.samples !== null ? state.samples / report.environment.sampleRateHz : 0;
      if (state.samples !== lastSamples) {
        lastSamples = state.samples;
        lastProgressAt = now;
      }

      const rss = sampleRss();
      const sample = {
        at: new Date(now).toISOString(),
        elapsedMs: now - startedAt.getTime(),
        state: state.state,
        completed: state.completed,
        total: state.total,
        completedSamples: state.samples,
        audioSeconds: Number(audioSeconds.toFixed(1)),
        heapUsedMiB: state.heapUsedMiB,
        browserRssMiB: rss.browserMiB,
        driverRssMiB: rss.driverMiB
      };
      report.samples.push(sample);
      if (report.memory.heapFirstMiB === null && sample.heapUsedMiB !== null) {
        report.memory.heapFirstMiB = sample.heapUsedMiB;
      }
      if (sample.heapUsedMiB !== null) {
        report.memory.heapLastMiB = sample.heapUsedMiB;
        report.memory.heapMaxMiB = Math.max(report.memory.heapMaxMiB ?? 0, sample.heapUsedMiB);
      }
      if (sample.browserRssMiB !== null) {
        report.memory.browserRssMaxMiB = Math.max(
          report.memory.browserRssMaxMiB ?? 0,
          sample.browserRssMiB
        );
      }
      if (sample.driverRssMiB !== null) {
        report.memory.driverRssMaxMiB = Math.max(
          report.memory.driverRssMaxMiB ?? 0,
          sample.driverRssMiB
        );
      }
      if (!report.milestones.audio60MinutesAt && audioSeconds >= 3600) {
        report.milestones.audio60MinutesAt = sample.at;
        log(`M10.2 milestone: 60 minutes of generated audio at ${sample.at}`);
      }
      if (!report.milestones.wall60MinutesAt && sample.elapsedMs >= 3_600_000) {
        report.milestones.wall60MinutesAt = sample.at;
        log(`G14 milestone: 60 minutes of sustained real inference at ${sample.at}`);
      }
      report.inference.finalState = state.state;
      report.inference.segments = {
        completed: state.completed ?? 0,
        total: state.total ?? 0
      };
      report.inference.completedSamples = state.samples ?? 0;
      report.inference.audioSeconds = Number(audioSeconds.toFixed(1));
      report.inference.wallSeconds = Number(((now - startedAt.getTime()) / 1000).toFixed(1));
      saveReport();
      log(
        `t=${(sample.elapsedMs / 60_000).toFixed(1)}m state=${state.state} ` +
          `${state.completed ?? '?'}/${state.total ?? '?'} segments audio=${audioSeconds.toFixed(0)}s` +
          (sample.heapUsedMiB !== null ? ` heap=${sample.heapUsedMiB}MiB` : '') +
          (sample.browserRssMiB !== null ? ` rss=${sample.browserRssMiB}MiB` : '')
      );

      if (state.state === 'complete') break;

      // The run died (pause/interrupt/crash) — resume it (G07 behaviour).
      if (state.state !== 'recording' && (await startConverting(page)))
        incident('auto-resume', `state=${state.state}`);

      // Watchdog: no durable progress for 30 minutes → force a reload+resume.
      if (now - lastProgressAt > STALL_MS) {
        if (lastForcedReloads >= 3) {
          throw new Error('no durable progress after 3 forced reloads — aborting');
        }
        lastForcedReloads += 1;
        incident('stall-reload', `no progress since ${(now - lastProgressAt) / 60_000}m ago`);
        await openBookScreen(page).catch((navError) => incident('nav-failed', navError));
        const forced = await startConverting(page);
        if (forced) incident('forced-resume', `attempt ${lastForcedReloads}`);
        lastProgressAt = Date.now();
      }
    }
    log(
      `generation completed: ${report.inference.segments.completed} segments, ` +
        `${report.inference.audioSeconds}s audio in ` +
        `${(report.inference.wallSeconds / 60).toFixed(1)}m`
    );

    // --- Record backend/voice from the first take --------------------------
    // Read IndexedDB directly: UI scraping breaks whenever the
    // markup changes, and the whole point is verifying which hardware
    // actually synthesized (M12).
    const takeFacts = await page.evaluate(async () => {
      const openDb = (name) =>
        new Promise((resolve, reject) => {
          const req = indexedDB.open(name);
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
      try {
        const db = await openDb('pandrator');
        const takes = await new Promise((resolve, reject) => {
          const tx = db.transaction('takes', 'readonly');
          const req = tx.objectStore('takes').getAll();
          req.onsuccess = () => resolve(req.result ?? []);
          req.onerror = () => reject(req.error);
        });
        const ready = takes
          .filter((take) => take.state === 'ready')
          .sort((a, b) => a.createdAt - b.createdAt);
        const first = ready[0] ?? null;
        return first
          ? {
              backend: first.backend,
              precision: first.precision,
              voice: first.voice,
              count: ready.length
            }
          : null;
      } catch {
        return null;
      }
    });
    if (takeFacts) {
      report.inference.backend = takeFacts.backend;
      report.inference.voice = takeFacts.voice;
      report.inference.takeMeta = `${takeFacts.voice} · ${takeFacts.backend}/${takeFacts.precision}`;
      log(
        `first take: backend=${takeFacts.backend} precision=${takeFacts.precision} ` +
          `voice=${takeFacts.voice} (${takeFacts.count} ready takes)`
      );
    } else {
      log('backend/voice lookup failed: no ready take found in IndexedDB');
    }
    saveReport();

    if (SKIP_EXPORT) {
      report.export = { book: null, chapters: [], ready: false, skipped: true };
      log('REALBOOK_SKIP_EXPORT=1 — stopping after generation');
    } else {
      await runExports(page);
    }

    report.ok = true;
    report.finishedAt = new Date().toISOString();
    saveReport();
    log(`PASS — report saved to ${path.relative(REPO_ROOT, REPORT_PATH)}`);
  } catch (error) {
    report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
    saveReport();
    log(`FAIL: ${report.error}`);
    process.exitCode = 1;
  } finally {
    if (context) await context.close().catch(() => {});
    server.kill('SIGTERM');
    saveReport();
  }
}

async function browserVersionOf(context, page) {
  try {
    const attached = context.browser()?.version();
    if (attached) return attached;
  } catch {
    // persistent contexts have no Browser handle — fall through to CDP
  }
  try {
    const session = await context.newCDPSession(page);
    const info = await session.send('Browser.getVersion');
    await session.detach().catch(() => {});
    return info.product;
  } catch {
    return 'unknown';
  }
}

async function runExports(page) {
  await openBookScreen(page);
  await page.getByText('More ways to save', { exact: true }).click();
  await page.getByLabel('Format').selectOption('mp3');
  await page.getByLabel('Quality', { exact: true }).selectOption('128');

  // --- Whole-book MP3 -----------------------------------------------------
  report.export.book = await saveAudio(
    page,
    0,
    path.join(EXPORT_DIR, `${path.basename(BOOK, '.epub')}.mp3`)
  );
  log(`book MP3 saved: ${report.export.book.bytes} bytes`);
  saveReport();

  // --- Per-chapter MP3 files (V1 requirement 8, M10.3) -------------------
  const titles = await page.getByLabel('What to save').locator('option').allTextContents();
  for (let index = 1; index < titles.length; index++) {
    const title = titles[index].trim();
    const name = `chapter-${String(index).padStart(2, '0')}-${slug(title)}.mp3`;
    const saved = await saveAudio(page, index, path.join(EXPORT_DIR, name));
    report.export.chapters.push({ index, title, ...saved });
    log(`chapter ${index}/${titles.length - 1} “${title}” saved`);
    saveReport();
  }

  report.export.ready = true;
  saveReport();
}

main().catch((error) => {
  console.error('[realbook] fatal:', error);
  process.exitCode = 1;
});

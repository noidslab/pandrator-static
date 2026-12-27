/** Real whole-book Firefox/GPU qualification. Build first; do not rebuild during a run.
 * FIREFOX_EXECUTABLE and FIREFOX_BOOK_OUTPUT (evidence directory) are required.
 * Optional FIREFOX_BOOK_EPUB, FIREFOX_BOOK_PROFILE and FIREFOX_BOOK_PORT.
 * Isolated profile persists so a failed qualification can be investigated/resumed.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, openSync, writeSync, closeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { startStaticServer, waitForServer, requireBuiltDist } from './tts-harness.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
const output = process.env.FIREFOX_BOOK_OUTPUT;
assert.ok(output, 'Set FIREFOX_BOOK_OUTPUT to an evidence directory.');
assert.ok(process.env.FIREFOX_EXECUTABLE, 'Set FIREFOX_EXECUTABLE to native Firefox.');
const book =
  process.env.FIREFOX_BOOK_EPUB ??
  path.join(root, 'tests/fixtures/real/the-strange-case-of-dr-jekyll-and-mr-hyde.epub');
const port = Number(process.env.FIREFOX_BOOK_PORT ?? 4521);
const origin = `http://127.0.0.1:${port}`;
const profile =
  process.env.FIREFOX_BOOK_PROFILE ?? path.join(tmpdir(), `pandrator-firefox-book-${Date.now()}`);
mkdirSync(output, { recursive: true });
const report = {
  startedAt: new Date().toISOString(),
  ok: false,
  profile,
  book: {
    name: path.basename(book),
    sha256: createHash('sha256').update(readFileSync(book)).digest('hex')
  },
  samples: [],
  interruptions: [],
  exports: [],
  errors: [],
  limits:
    'Process working set includes isolated Firefox and descendants, excludes GPU VRAM. Firefox exposes no JS heap metric here. Numerical join checks do not replace human listening.'
};
const save = () => writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
const log = (s) => {
  console.log(`[firefox-book] ${s}`);
  save();
};
requireBuiltDist(root);
const server = startStaticServer(root, port);
let browser, page;
async function select(label, value) {
  await page.evaluate(
    ({ label, value }) => {
      const el = [...document.querySelectorAll('label')]
        .find((l) => l.firstChild?.textContent.trim() === label)
        ?.querySelector('select');
      if (!el) throw new Error(`Missing select ${label}`);
      el.value = value;
      el.dispatchEvent(new Event('change', { bubbles: true }));
    },
    { label, value }
  );
}
async function records(store) {
  return page.evaluate(
    (store) =>
      new Promise((resolve, reject) => {
        const open = indexedDB.open('pandrator');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const req = db.transaction(store).objectStore(store).getAll();
          req.onsuccess = () => {
            resolve(req.result);
            db.close();
          };
          req.onerror = () => {
            reject(req.error);
            db.close();
          };
        };
      }),
    store
  );
}
async function setupPage() {
  page = await browser.newPage();
  page.setDefaultTimeout(600_000);
  await page.evaluateOnNewDocument(() => {
    window.bookAudit = { workers: 0, results: [], errors: [], dbReads: 0 };
    const get = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (...args) {
      window.bookAudit.dbReads++;
      return get.apply(this, args);
    };
    const getAll = IDBIndex.prototype.getAll;
    IDBIndex.prototype.getAll = function (...args) {
      window.bookAudit.dbReads++;
      return getAll.apply(this, args);
    };
    const Original = window.Worker;
    window.Worker = class extends Original {
      constructor(...args) {
        super(...args);
        window.bookAudit.workers++;
        this.addEventListener('message', ({ data }) => {
          if (data.type === 'synth-result') {
            const { pcm, ...facts } = data.result;
            facts.sampleCount = pcm.length;
            window.bookAudit.results.push(facts);
          }
          if (data.type === 'synth-error') window.bookAudit.errors.push(data.error);
        });
      }
    };
  });
  page.on('pageerror', (e) => report.errors.push(String(e)));
  await page.goto(origin);
  await page.waitForSelector('[data-testid="import-file"], [data-testid="play"]');
}
function memory() {
  if (process.platform !== 'win32') return null;
  const pid = browser.process().pid;
  const script = `$all=Get-CimInstance Win32_Process; $ids=@(${pid}); do { $next=@($all | Where-Object { $_.ParentProcessId -in $ids -and $_.ProcessId -notin $ids } | ForEach-Object { $_.ProcessId }); $ids += $next } while ($next.Count -gt 0); Write-Output (Get-Process -Id $ids -ErrorAction SilentlyContinue | Measure-Object WorkingSet64 -Sum).Sum`;
  return Number(
    execFileSync('powershell.exe', ['-NoProfile', '-Command', script], { encoding: 'utf8' }).trim()
  );
}
async function state() {
  const jobs = await records('jobs'),
    takes = (await records('takes')).filter((t) => t.state === 'ready');
  const storage = await page.evaluate(() => navigator.storage.estimate());
  const audit = await page.evaluate(() => window.bookAudit);
  assert.ok(
    takes.every((t) => t.backend === 'webgpu' && t.precision === 'fp32'),
    'CPU fallback forbidden in this qualification'
  );
  assert.deepEqual(audit.errors, []);
  return {
    at: new Date().toISOString(),
    job: jobs[0],
    ready: takes.length,
    takeBytes: takes.reduce((n, t) => n + t.fileSize, 0),
    audioSeconds: takes.reduce((n, t) => n + t.sampleCount / t.sampleRate, 0),
    storageBytes: storage.usage,
    browserWorkingSetBytes: memory(),
    audit: {
      workers: audit.workers,
      dbReads: audit.dbReads,
      resultCount: audit.results.length,
      lastResult: audit.results.at(-1)
    }
  };
}
const savedCount = () =>
  page.evaluate(() => document.querySelectorAll('[data-testid="saved-files"] li').length);
async function exportBook(format, scope = 'book') {
  const previous = await savedCount();
  await page.evaluate(
    ({ format, scope }) => {
      const choose = (label, value) => {
        const element = document.querySelector(`select[aria-label="${label}"]`);
        element.value = value;
        element.dispatchEvent(new Event('change', { bubbles: true }));
      };
      choose('Format', format);
      choose('What to save', scope === 'book' ? '' : scope);
    },
    { format, scope }
  );
  await page.click('[data-testid="save"]');
  await page.waitForFunction(
    (count) => document.querySelectorAll('[data-testid="saved-files"] li').length > count,
    {},
    previous
  );
  const rows = await records('kv');
  const record = rows
    .filter((r) => r.key.startsWith('exports:'))
    .flatMap((r) => r.value)
    .filter((r) => r.state === 'ready')
    .sort((a, b) => b.createdAt - a.createdAt)[0];
  assert.equal(record.manifest.format, format);
  assert.equal(record.manifest.scope.kind, scope === 'book' ? 'book' : 'chapter');
  const filename =
    scope === 'book' ? `book.${format}` : `chapter-${report.exports.length}.${format}`;
  const dest = openSync(path.join(output, filename), 'w');
  try {
    for (let offset = 0; offset < record.byteLength; offset += 1024 * 1024) {
      const base64 = await page.evaluate(
        async ({ filePath, offset }) => {
          const parts = filePath.split('/');
          let dir = await navigator.storage.getDirectory();
          for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
          const file = await (await dir.getFileHandle(parts.at(-1))).getFile();
          const bytes = new Uint8Array(
            await file.slice(offset, offset + 1024 * 1024).arrayBuffer()
          );
          let binary = '';
          for (let i = 0; i < bytes.length; i += 8192)
            binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
          return btoa(binary);
        },
        { filePath: record.filePath, offset }
      );
      writeSync(dest, Buffer.from(base64, 'base64'));
    }
  } finally {
    closeSync(dest);
  }
  report.exports.push({ ...record, localFile: filename });
  log(`exported ${filename}: ${record.byteLength} bytes`);
  return record;
}
try {
  await waitForServer(origin);
  browser = await puppeteer.launch({
    browser: 'firefox',
    executablePath: process.env.FIREFOX_EXECUTABLE,
    userDataDir: profile,
    headless: false,
    args: ['-no-remote'],
    extraPrefsFirefox: { 'dom.webgpu.enabled': true, 'dom.webgpu.workers.enabled': true }
  });
  report.browser = await browser.version();
  await setupPage();
  if (!(await records('projects')).length) {
    await (await page.$('[data-testid="import-file"]')).uploadFile(book);
    await page.waitForSelector('[data-testid="import-summary"]');
    report.import = await page.$eval('[data-testid="import-summary"]', (el) => el.textContent);
    await page.click('[data-testid="chapter-toggle"]');
    await page.waitForSelector('[data-testid="passage"]');
    report.review = {
      text: await page.$eval('[data-testid="passage"]', (element) => element.textContent)
    };
  }
  report.segments = (await records('segments')).sort((a, b) => a.ordinal - b.ordinal);
  report.chapters = (await records('chapters')).sort((a, b) => a.ordinal - b.ordinal);
  log(`imported ${report.segments.length} segments in ${report.chapters.length} chapters`);
  await page.waitForSelector('[data-testid="play"]');
  await page.evaluate(() => (document.querySelector('.advanced').open = true));
  await select('Engine', 'webgpu-fp32');
  const start = () => page.click('[data-testid="convert"]');
  await start();
  let interrupted = false,
    lastReady = -1,
    lastProgress = Date.now();
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 20_000));
    const sample = await state();
    report.samples.push(sample);
    log(
      `${sample.ready}/${report.segments.length} ready, ${Math.round(sample.audioSeconds)}s audio, ${Math.round(sample.browserWorkingSetBytes / 1048576)} MiB working set`
    );
    if (sample.ready !== lastReady) {
      lastReady = sample.ready;
      lastProgress = Date.now();
    }
    assert.ok(Date.now() - lastProgress < 10 * 60_000, 'No durable progress for ten minutes');
    assert.notEqual(sample.job?.state, 'failed', sample.job?.lastError);
    if (!interrupted && sample.ready >= 3 && sample.ready < report.segments.length) {
      const before = (await records('takes')).filter((t) => t.state === 'ready');
      await page.close();
      await setupPage();
      await page.waitForSelector('[data-testid="recording-state"][data-state="partial"]', {
        timeout: 60_000
      });
      const after = (await records('takes')).filter((t) => t.state === 'ready');
      for (const take of before)
        assert.ok(after.some((t) => t.id === take.id && t.sha256 === take.sha256));
      report.interruptions.push({
        before: before.map((t) => ({ id: t.id, sha256: t.sha256 })),
        after: after.map((t) => ({ id: t.id, sha256: t.sha256 })),
        state: 'interrupted'
      });
      log(`reopened tab: ${before.length} saved takes preserved`);
      await start();
      interrupted = true;
    }
    if (sample.job?.state === 'completed') break;
  }
  const takes = (await records('takes')).filter((t) => t.state === 'ready');
  assert.equal(takes.length, report.segments.length, 'No missing or duplicate takes after resume');
  assert.equal(new Set(takes.map((t) => t.segmentId)).size, report.segments.length);
  assert.ok(interrupted, 'Tab-close resume must be exercised');
  report.takes = takes;
  // The finished book downloads by itself first.
  await page.waitForSelector('[data-testid="saved-files"] li[data-state="ready"]');
  await page.waitForSelector('[data-testid="save"]');
  const wav = await exportBook('wav');
  assert.deepEqual(
    wav.manifest.plan.takes.map((t) => t.segmentId),
    report.segments.map((s) => s.id)
  );
  assert.equal(wav.byteLength, 44 + wav.manifest.plan.totalFrames * 2);
  await exportBook('mp3');
  for (const chapter of report.chapters)
    if (report.segments.some((s) => s.chapterId === chapter.id))
      await exportBook('mp3', chapter.id);
  report.final = await state();
  assert.deepEqual(report.errors, []);
  report.ok = true;
  report.finishedAt = new Date().toISOString();
  log('PASS: whole book, tab-close resume, WAV/MP3 and chapter exports');
} catch (error) {
  report.error = String(error.stack ?? error);
  if (page && !page.isClosed()) {
    report.lastPage = await page.evaluate(() => document.body.innerText).catch(() => null);
    await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
  }
  log(`FAIL: ${report.error}`);
  throw error;
} finally {
  save();
  await browser?.close();
  server.kill();
}

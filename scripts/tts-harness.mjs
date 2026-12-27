/**
 * Shared browser-TTS harness for `test:tts-real` and `test:soak`.
 *
 * Both scripts drive the PRODUCTION static build in headless Chromium and
 * decode the WAV bytes themselves — assertions never trust UI text alone.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

export const REAL_BACKENDS = new Set(['webgpu', 'wasm']);

export function requireBuiltDist(webRoot) {
  if (!existsSync(path.join(webRoot, 'dist', 'index.html'))) {
    throw new Error('dist/index.html missing — run `npm run build` first.');
  }
}

export function requireFixture(fixturePath) {
  if (!existsSync(fixturePath)) {
    throw new Error(`Fixture missing: ${fixturePath} — run \`npm run assets:prepare\`.`);
  }
}

export async function waitForServer(origin, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(origin + '/');
      if (response.ok) return;
    } catch {
      // Server not up yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Static server did not come up at ${origin}`);
}

export function startStaticServer(webRoot, port) {
  const server = spawn(
    process.execPath,
    ['scripts/serve-static.mjs', 'dist', '--port', String(port), '--cross-origin-isolated'],
    { cwd: webRoot, stdio: ['ignore', 'pipe', 'pipe'] }
  );
  server.stderr.on('data', (chunk) => process.stderr.write(`[serve] ${chunk}`));
  return server;
}

/** Decode PCM16 WAV bytes → { channels, sampleRate, durationSeconds, peak, rms }. */
export function decodeWav(buffer) {
  if (buffer.length < 44 || buffer.toString('ascii', 0, 4) !== 'RIFF') {
    throw new Error('Not a RIFF/WAVE file');
  }
  let offset = 12;
  let channels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let samples = null;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    if (id === 'fmt ') {
      channels = buffer.readUInt16LE(offset + 10);
      sampleRate = buffer.readUInt32LE(offset + 12);
      bitsPerSample = buffer.readUInt16LE(offset + 22);
    } else if (id === 'data') {
      samples = buffer.subarray(offset + 8, offset + 8 + size);
    }
    offset += 8 + size + (size % 2);
  }
  if (!samples || bitsPerSample !== 16) {
    throw new Error(`Unsupported WAV layout (bits=${bitsPerSample}, data=${Boolean(samples)})`);
  }
  const count = Math.floor(samples.length / 2);
  let peak = 0;
  let sumSquares = 0;
  for (let i = 0; i < count; i += 1) {
    const value = Math.abs(samples.readInt16LE(i * 2)) / 32768;
    if (value > peak) peak = value;
    sumSquares += value * value;
  }
  return {
    channels,
    sampleRate,
    durationSeconds: count / Math.max(1, sampleRate) / Math.max(1, channels),
    peak,
    rms: Math.sqrt(sumSquares / Math.max(1, count))
  };
}

export function parseDiagnostics(diagnosticsText) {
  const backend = diagnosticsText.match(/backend\s+(\w+)/)?.[1] ?? '';
  const sampleRate = Number(diagnosticsText.match(/(\d+) Hz/)?.[1] ?? 0);
  const engineLoadMs = Number(diagnosticsText.match(/engine (\d+) ms/)?.[1] ?? -1);
  const synthesisMs = Number(diagnosticsText.match(/synthesis (\d+) ms/)?.[1] ?? -1);
  const peak = Number(diagnosticsText.match(/peak ([\d.]+)/)?.[1] ?? -1);
  return { backend, sampleRate, engineLoadMs, synthesisMs, peak };
}

export async function importFixture(page, origin, fixturePath) {
  await page.goto(`${origin}/`);
  await page.getByTestId('import-file').setInputFiles(fixturePath);
  await page.getByTestId('import-summary').waitFor({ state: 'attached', timeout: 120_000 });
}

/** Fetch the current preview WAV bytes back out of the page. */
async function fetchCurrentWav(page) {
  const wavBase64 = await page.evaluate(async () => {
    const audio = document.querySelector('[data-testid="tts-audio"]');
    const response = await fetch(audio.getAttribute('src'));
    const buffer = await response.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(binary);
  });
  return Buffer.from(wavBase64, 'base64');
}

/**
 * Click "Try this voice" and wait for a NEW audio result. Returns the
 * decoded WAV, the diagnostics line, and the page's JS heap sample.
 */
export async function runPreviewOnce(page, previousSrc = null) {
  const startedAt = Date.now();
  await page.getByTestId('generate-preview').click();
  await page.waitForFunction(
    (previous) => {
      const audio = document.querySelector('[data-testid="tts-audio"]');
      return audio !== null && audio.getAttribute('src') !== previous;
    },
    previousSrc,
    { timeout: 600_000 }
  );
  const src = await page.getByTestId('tts-audio').getAttribute('src');
  const diagnosticsText = (await page.getByTestId('tts-diagnostics').textContent()) ?? '';
  const wav = decodeWav(await fetchCurrentWav(page));
  const heapUsedBytes = await page.evaluate(
    () => globalThis.performance?.memory?.usedJSHeapSize ?? null
  );
  return {
    wav,
    diagnosticsText,
    src,
    heapUsedBytes,
    elapsedMs: Date.now() - startedAt,
    parsed: parseDiagnostics(diagnosticsText)
  };
}

/** Shared hard guards: real backend, audible real audio, no substitutions. */
export function assertRealAudio(run) {
  if (!REAL_BACKENDS.has(run.parsed.backend)) {
    throw new Error(`Non-real backend reported: "${run.parsed.backend}" (${run.diagnosticsText})`);
  }
  if (run.wav.durationSeconds < 0.5) {
    throw new Error(`Audio too short: ${run.wav.durationSeconds.toFixed(3)} s`);
  }
  if (run.wav.peak < 0.01) {
    throw new Error(
      `Audio is (near-)silent (peak ${run.wav.peak.toFixed(5)}) — refusing to accept mock/empty output.`
    );
  }
  if (/mock|placeholder|dummy/i.test(run.diagnosticsText)) {
    throw new Error(`Diagnostics report a substitution: ${run.diagnosticsText}`);
  }
}

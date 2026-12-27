// Isolated measurements only; uses the same public APIs as production.
import { loadLocalKokoro } from '../../src/lib/tts/local-kokoro.ts';
import { KokoroTTS } from 'kokoro-js';
import { Tensor } from '@huggingface/transformers';
let model;
let capture;
const cache = new Map();
const root = new URL('../../', globalThis.location.href).href;
async function prepare(text) {
  const before = performance.now();
  const ids = await capture.generate(text, { voice: 'af_heart', speed: 1 });
  return { ids, preparationMs: performance.now() - before };
}
function summarize(audio, ms, preparationMs, tokens) {
  let peak = 0,
    sum = 0;
  for (const value of audio.audio) {
    if (!Number.isFinite(value)) throw new Error('Non-finite output');
    peak = Math.max(peak, Math.abs(value));
    sum += value * value;
  }
  if (peak < 0.001 || peak > 2) throw new Error(`Invalid peak: ${peak}`);
  return {
    elapsedMs: ms,
    preparationMs,
    tokens,
    samples: audio.audio.length,
    audioSeconds: audio.audio.length / audio.sampling_rate,
    peak,
    rms: Math.sqrt(sum / audio.audio.length)
  };
}
globalThis.onmessage = async ({ data }) => {
  try {
    if (!model) {
      model = await loadLocalKokoro(root, { device: 'webgpu', dtype: 'fp32' });
      capture = new KokoroTTS(null, model.tokenizer);
      // Capture normalized/tokenized IDs at the public inference boundary.
      capture.generate_from_ids = async (ids) => ids;
    }
    if (data.mode === 'batch-probe') {
      const { ids } = await prepare(data.texts[0]);
      const row = new Float32Array(
        await (await fetch(`${root}models/kokoro/voices/af_heart.bin`)).arrayBuffer()
      ).slice(256 * (ids.dims[1] - 2), 256 * (ids.dims[1] - 1));
      const batched = new BigInt64Array(ids.data.length * 2);
      batched.set(ids.data);
      batched.set(ids.data, ids.data.length);
      const styles = new Float32Array(512);
      styles.set(row);
      styles.set(row, 256);
      const before = performance.now();
      const output = await model.model({
        input_ids: new Tensor('int64', batched, [2, ids.dims[1]]),
        style: new Tensor('float32', styles, [2, 256]),
        speed: new Tensor('float32', [1], [1])
      });
      globalThis.postMessage({
        batchAccepted: true,
        dims: output.waveform.dims,
        elapsedMs: performance.now() - before
      });
      return;
    }
    let cacheSetupMs = 0;
    if (data.mode === 'cached') {
      const before = performance.now();
      for (const text of data.texts)
        if (!cache.has(text)) cache.set(text, (await prepare(text)).ids);
      cacheSetupMs = performance.now() - before;
    }
    const started = performance.now();
    const samples = [];
    let next = data.mode === 'ahead' ? prepare(data.texts[0]) : null;
    for (let i = 0; i < data.texts.length; i++) {
      const before = performance.now();
      const prepared =
        data.mode === 'cached'
          ? { ids: cache.get(data.texts[i]), preparationMs: 0 }
          : next
            ? await next
            : await prepare(data.texts[i]);
      const audioPromise = model.generate_from_ids(prepared.ids, { voice: 'af_heart', speed: 1 });
      // Kick off the next text's preprocessing while this model call is pending.
      next = data.mode === 'ahead' && i + 1 < data.texts.length ? prepare(data.texts[i + 1]) : null;
      const audio = await audioPromise;
      samples.push(
        summarize(audio, performance.now() - before, prepared.preparationMs, prepared.ids.dims[1])
      );
    }
    const elapsedMs = performance.now() - started;
    globalThis.postMessage({
      mode: data.mode,
      elapsedMs,
      cacheSetupMs,
      samples,
      realtimeFactor: (samples.reduce((n, s) => n + s.audioSeconds, 0) * 1000) / elapsedMs
    });
  } catch (error) {
    globalThis.postMessage({ error: String(error), mode: data.mode });
  }
};

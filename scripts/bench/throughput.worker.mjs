// Opt-in WebGPU-only measurement. No changes to the production worker.
import { loadLocalKokoro } from '../../src/lib/tts/local-kokoro.ts';
let model;
globalThis.onmessage = async ({ data }) => {
  try {
    const start = performance.now();
    if (!model) {
      model = await loadLocalKokoro(new URL('../../', globalThis.location.href).href, {
        device: 'webgpu',
        dtype: 'fp32'
      });
    }
    const loadMs = performance.now() - start;
    const samples = [];
    for (const text of data.texts) {
      const before = performance.now();
      const audio = await model.generate(text, { voice: 'af_heart', speed: 1 });
      const synthesisMs = performance.now() - before;
      let peak = 0;
      let sum = 0;
      for (const value of audio.audio) {
        if (!Number.isFinite(value)) throw new Error('Non-finite model output');
        peak = Math.max(peak, Math.abs(value));
        sum += value * value;
      }
      if (peak < 0.001 || peak > 2) throw new Error(`Invalid audio peak: ${peak}`);
      samples.push({
        chars: text.length,
        synthesisMs,
        audioSeconds: audio.audio.length / audio.sampling_rate,
        peak,
        rms: Math.sqrt(sum / audio.audio.length)
      });
    }
    globalThis.postMessage({ loadMs, elapsedMs: performance.now() - start, samples });
  } catch (error) {
    globalThis.postMessage({ error: String(error) });
  }
};

// Opt-in experiment only; never imported by the application.
import {
  loadLocalKokoro,
  configureLocalRuntime,
  LocalKokoro
} from '../../src/lib/tts/local-kokoro.ts';
import { AutoTokenizer, StyleTextToSpeech2Model } from '@huggingface/transformers';
import { KokoroTTS } from 'kokoro-js';
let dispatches = 0;
const prototype = globalThis.GPUComputePassEncoder?.prototype;
if (prototype) {
  const original = prototype.dispatchWorkgroups;
  prototype.dispatchWorkgroups = function (...args) {
    dispatches++;
    return original.apply(this, args);
  };
}
self.onmessage = async ({ data }) => {
  try {
    const started = performance.now();
    const appRoot = new URL('../../', self.location.href).href;
    const root = data.dtype === 'fp16-mixed' ? `${appRoot}benchmark/` : appRoot;
    let model;
    if (data.dtype === 'fp32-nhwc') {
      configureLocalRuntime(root);
      const [network, tokenizer] = await Promise.all([
        StyleTextToSpeech2Model.from_pretrained('models/kokoro', {
          device: 'webgpu',
          dtype: 'fp32',
          session_options: { executionProviders: [{ name: 'webgpu', preferredLayout: 'NHWC' }] }
        }),
        AutoTokenizer.from_pretrained('models/kokoro')
      ]);
      model = new LocalKokoro(new KokoroTTS(network, tokenizer), root);
    } else {
      model = await loadLocalKokoro(root, {
        device: 'webgpu',
        dtype: data.dtype === 'fp16-mixed' ? 'fp16' : data.dtype
      });
    }
    const loadMs = performance.now() - started;
    for (let repeat = 0; repeat < 3; repeat++) {
      const before = dispatches;
      const time = performance.now();
      const result = await model.generate(data.text, { voice: 'af_heart', speed: 1 });
      const inferenceMs = performance.now() - time;
      const pcm = result.audio;
      let peak = 0,
        sum = 0,
        nonfinite = 0;
      for (const value of pcm) {
        if (!Number.isFinite(value)) nonfinite++;
        peak = Math.max(peak, Math.abs(value));
        sum += value * value;
      }
      self.postMessage({
        repeat,
        dtype: data.dtype,
        loadMs,
        inferenceMs,
        dispatches: dispatches - before,
        sampleRate: result.sampling_rate,
        samples: pcm.length,
        peak,
        rms: Math.sqrt(sum / pcm.length),
        nonfinite
      });
      if (repeat === 2) {
        const audio = pcm.slice().buffer;
        self.postMessage({ audio }, [audio]);
      }
    }
    self.postMessage({ done: true });
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};

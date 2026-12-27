// Opt-in experiment only. No app changes, model edits, or vendor bundle patches.
import { env, InferenceSession, Tensor } from 'onnxruntime-web';
import { installLstmExperiment } from './lstm-kernel.mjs';
import { microcheck } from './lstm-validation.mjs';
const root = new URL('../../', globalThis.location.href).href;
function stats(values) {
  let peak = 0,
    sum = 0;
  for (const x of values) {
    if (!Number.isFinite(x)) throw new Error('Non-finite audio');
    peak = Math.max(peak, Math.abs(x));
    sum += x * x;
  }
  if (peak < 0.001 || peak > 2) throw new Error('Invalid audio amplitude');
  return {
    samples: values.length,
    audioSeconds: values.length / 24000,
    peak,
    rms: Math.sqrt(sum / values.length)
  };
}
globalThis.onmessage = async ({ data }) => {
  const report = {};
  try {
    const source = await (await fetch(`${root}benchmark/lstm-original.wgsl`)).text();
    report.micro = await microcheck(source);
    globalThis.postMessage({ phase: 'micro', results: report.micro });
    const experiment = installLstmExperiment(source);
    env.wasm.wasmPaths = `${root}models/kokoro/ort/`;
    const input = await (await fetch(`${root}benchmark/profile-input.json`)).json();
    const voice = new Float32Array(
      await (await fetch(`${root}models/kokoro/voices/af_heart.bin`)).arrayBuffer()
    );
    const count = input.inputIds.length;
    const feeds = {
      input_ids: new Tensor('int64', BigInt64Array.from(input.inputIds, BigInt), [1, count]),
      style: new Tensor('float32', voice.slice((count - 2) * 256, (count - 1) * 256), [1, 256]),
      speed: new Tensor('float32', [1], [1])
    };
    const start = performance.now();
    const session = await InferenceSession.create(`${root}models/kokoro/onnx/model_compact.onnx`, {
      executionProviders: ['webgpu']
    });
    report.loadMs = performance.now() - start;
    report.runs = [];
    if (data.validation) {
      const cases = await (await fetch(`${root}benchmark/lstm-validation-inputs.json`)).json();
      report.cases = [];
      for (const item of cases) {
        const v = new Float32Array(
          await (await fetch(`${root}models/kokoro/voices/${item.voice}.bin`)).arrayBuffer()
        );
        const n = item.inputIds.length;
        const caseFeeds = {
          input_ids: new Tensor('int64', BigInt64Array.from(item.inputIds, BigInt), [1, n]),
          style: new Tensor('float32', v.slice((n - 2) * 256, (n - 1) * 256), [1, 256]),
          speed: new Tensor('float32', [1], [1])
        };
        const result = { name: item.name, text: item.text, voice: item.voice, tokens: n, runs: [] };
        const pcmByVariant = {};
        for (const [variant, warmup] of [
          ['original', true],
          ['parallel', true],
          ['original', false],
          ['parallel', false]
        ]) {
          experiment.enabled = variant === 'parallel';
          const before = performance.now();
          const output = await session.run(caseFeeds);
          const elapsedMs = performance.now() - before;
          const pcm = output[session.outputNames[0]].data;
          const run = { name: item.name, variant, warmup, elapsedMs, ...stats(pcm) };
          result.runs.push({ ...run });
          report.runs.push(run);
          if (!warmup) pcmByVariant[variant] = pcm.slice();
          globalThis.postMessage({ phase: 'run', ...run });
        }
        const a = pcmByVariant.original,
          b = pcmByVariant.parallel;
        result.sameLength = a.length === b.length;
        if (result.sameLength) {
          let aa = 0,
            bb = 0,
            ab = 0,
            diff = 0,
            max = 0;
          for (let i = 0; i < a.length; i++) {
            aa += a[i] * a[i];
            bb += b[i] * b[i];
            ab += a[i] * b[i];
            diff += (a[i] - b[i]) ** 2;
            max = Math.max(max, Math.abs(a[i] - b[i]));
          }
          result.comparison = {
            correlation: ab / Math.sqrt(aa * bb),
            normalizedRmse: Math.sqrt(diff / aa),
            maxAbs: max
          };
        }
        // A drift screening threshold, not a perceptual quality guarantee.
        result.driftScreenPassed = result.sameLength && result.comparison.correlation >= 0.99;
        report.cases.push(result);
      }
      report.experiment = experiment;
      report.driftScreenPassed = report.cases.every((c) => c.driftScreenPassed);
      await session.release();
      globalThis.postMessage({ done: true, ...report });
      return;
    }
    const audio = {};
    const schedule = data.audioOnly
      ? [
          ['original', true],
          ['parallel', true],
          ['original', false]
        ]
      : [
          ['original', true],
          ['parallel', true],
          ['original', false],
          ['parallel', false],
          ['parallel', false],
          ['original', false]
        ];
    for (const [variant, warmup] of schedule) {
      experiment.enabled = variant === 'parallel';
      const before = performance.now();
      const output = await session.run(feeds);
      const elapsedMs = performance.now() - before;
      const pcm = output[session.outputNames[0]].data;
      const run = { variant, warmup, elapsedMs, ...stats(pcm) };
      report.runs.push(run);
      if (data.audioOnly)
        audio[variant === 'original' && audio.original ? 'originalRepeat' : variant] =
          Array.from(pcm);
      globalThis.postMessage({ phase: 'run', ...run });
    }
    if (data.audioOnly) {
      report.comparisons = {};
      for (const name of ['parallel', 'originalRepeat']) {
        const a = audio.original,
          b = audio[name];
        if (a.length !== b.length) throw new Error('Output length changed');
        let aa = 0,
          bb = 0,
          ab = 0,
          difference = 0,
          maxAbs = 0;
        for (let i = 0; i < a.length; i++) {
          aa += a[i] * a[i];
          bb += b[i] * b[i];
          ab += a[i] * b[i];
          difference += (a[i] - b[i]) ** 2;
          maxAbs = Math.max(maxAbs, Math.abs(a[i] - b[i]));
        }
        report.comparisons[name] = {
          correlation: ab / Math.sqrt(aa * bb),
          normalizedRmse: Math.sqrt(difference / aa),
          maxAbs
        };
      }
      report.audio = { original: audio.original, parallel: audio.parallel };
    }
    report.experiment = experiment;
    if (experiment.replacedShaders !== 1 || experiment.candidateDispatches === 0)
      throw new Error('Replacement did not execute');
    await session.release();
    globalThis.postMessage({ done: true, ...report });
  } catch (error) {
    globalThis.postMessage({ error: String(error), ...report });
  }
};

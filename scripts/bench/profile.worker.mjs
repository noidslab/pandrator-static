// Opt-in observation of the production native-WebGPU runtime. No vendor patches.
import { env, InferenceSession, Tensor } from 'onnxruntime-web';
import { installLstmExperiment } from './lstm-kernel.mjs';
import { microcheck } from './lstm-validation.mjs';
import { installConvExperiment } from './conv-kernel.mjs';
const root = new URL('../../', globalThis.location.href).href;
const logs = [];
let captureShaders = false;
let pumpReadbacks = false;
const shaders = [];
const shaderLabels = new WeakMap();
for (const method of ['log', 'warn', 'error', 'info', 'debug']) {
  const original = console[method].bind(console);
  console[method] = (...args) => {
    const text = args.map(String).join(' ');
    if (logs.length < 30_000) logs.push({ method, text });
    // Keep large profiles inside the worker report, not the DevTools transport.
    if (text.length < 500 && logs.length < 15) original(...args);
  };
}
let active = null;
let adapterFacts;
let deviceFacts;
let gpuDevice;
let querySet;
let passQueries = [];
const queryPasses = new WeakMap();
const pipelineNames = new WeakMap();
const passNames = new WeakMap();
function instrument(proto, name, observe) {
  if (!proto?.[name]) return;
  const original = proto[name];
  proto[name] = function (...args) {
    const start = performance.now();
    const result = original.apply(this, args);
    const duration = performance.now() - start;
    const sample = active;
    if (sample) {
      const entry = (sample.api[name] ??= { count: 0, hostMs: 0 });
      entry.count++;
      entry.hostMs += duration;
    }
    observe?.call(this, args, result, start, sample);
    return result;
  };
}
instrument(globalThis.GPUAdapter?.prototype, 'requestDevice', function (args, result) {
  adapterFacts = {
    info: this.info
      ? {
          vendor: this.info.vendor,
          architecture: this.info.architecture,
          device: this.info.device,
          description: this.info.description
        }
      : null,
    features: [...this.features]
  };
  result.then((device) => {
    gpuDevice = device;
    deviceFacts = { features: [...device.features], requested: args[0] };
  });
});
for (const name of ['createComputePipeline', 'createComputePipelineAsync']) {
  instrument(globalThis.GPUDevice?.prototype, name, (args, result) => {
    const label =
      shaderLabels.get(args[0].compute?.module) ||
      args[0].label ||
      args[0].compute?.module?.label ||
      'unlabelled';
    if (result instanceof Promise) result.then((p) => pipelineNames.set(p, label));
    else pipelineNames.set(result, label);
  });
}
instrument(globalThis.GPUComputePassEncoder?.prototype, 'setPipeline', function (args) {
  passNames.set(this, pipelineNames.get(args[0]) || args[0].label || 'unlabelled');
});
instrument(
  globalThis.GPUComputePassEncoder?.prototype,
  'dispatchWorkgroups',
  function (args, result, start, sample) {
    if (sample) {
      const label = passNames.get(this) || 'unlabelled';
      sample.dispatches[label] = (sample.dispatches[label] || 0) + 1;
      const record = queryPasses.get(this);
      if (record) record.labels[label] = (record.labels[label] || 0) + 1;
    }
  }
);
instrument(globalThis.GPUBuffer?.prototype, 'mapAsync', function (args, result, start, sample) {
  if (sample) {
    const entry = {
      start,
      end: null,
      mode: args[0],
      bytes: args[2] ?? this.size,
      label: this.label
    };
    sample.maps.push(entry);
    let pump;
    if (pumpReadbacks) {
      entry.pumps = 0;
      pump = setInterval(() => {
        if (entry.pumps >= 500) {
          clearInterval(pump);
          return;
        }
        entry.pumps++;
        gpuDevice.queue.submit([]);
      }, 4);
    }
    result.then(
      () => {
        clearInterval(pump);
        entry.end = performance.now();
      },
      () => {
        clearInterval(pump);
        entry.end = performance.now();
        entry.failed = true;
      }
    );
  }
});
instrument(globalThis.GPUQueue?.prototype, 'submit', (args, result, start, sample) => {
  if (sample) sample.submissions.push(start);
});
instrument(globalThis.GPUQueue?.prototype, 'writeBuffer', (args, result, start, sample) => {
  if (sample) {
    const elementBytes = args[2].BYTES_PER_ELEMENT ?? 1;
    sample.uploadBytes +=
      args[4] !== undefined
        ? args[4] * elementBytes
        : args[2].byteLength - (args[3] ?? 0) * elementBytes;
  }
});
const beginComputePass = globalThis.GPUCommandEncoder?.prototype.beginComputePass;
if (beginComputePass)
  globalThis.GPUCommandEncoder.prototype.beginComputePass = function (descriptor = {}) {
    let record;
    if (active && querySet && !descriptor.timestampWrites && passQueries.length < 2048) {
      record = { labels: {}, index: passQueries.length * 2 };
      passQueries.push(record);
      descriptor = {
        ...descriptor,
        timestampWrites: {
          querySet,
          beginningOfPassWriteIndex: record.index,
          endOfPassWriteIndex: record.index + 1
        }
      };
    }
    const pass = beginComputePass.call(this, descriptor);
    if (record) queryPasses.set(pass, record);
    return pass;
  };
for (const [type, methods] of [
  ['GPUDevice', ['createBuffer', 'createBindGroup', 'createCommandEncoder', 'createShaderModule']],
  ['GPUCommandEncoder', ['beginComputePass', 'copyBufferToBuffer', 'finish']],
  ['GPUComputePassEncoder', ['setBindGroup', 'end']]
])
  for (const method of methods) instrument(globalThis[type]?.prototype, method);
function unionMs(intervals) {
  const sorted = intervals.filter((x) => x.end !== null).sort((a, b) => a.start - b.start);
  let total = 0,
    end = -Infinity;
  for (const entry of sorted) {
    total += Math.max(0, entry.end - Math.max(entry.start, end));
    end = Math.max(end, entry.end);
  }
  return total;
}
instrument(globalThis.GPUDevice?.prototype, 'createShaderModule', (args, result) => {
  if (captureShaders && ['Conv2dMM', 'Transpose'].includes(args[0].label)) {
    if (args[0].label === 'Conv2dMM') shaderLabels.set(result, 'Conv2dMM#' + shaders.length);
    shaders.push({ label: args[0].label, code: args[0].code });
  }
});
globalThis.onmessage = async ({ data }) => {
  captureShaders = !!data.captureShaders;
  pumpReadbacks = !!data.pumpReadbacks;
  let cellChecks;
  let convExperiment;
  try {
    if (data.optimized) {
      const source = await (await fetch(`${root}benchmark/lstm-original.wgsl`)).text();
      if (data.checkCells) {
        cellChecks = await microcheck(source);
        globalThis.postMessage({ phase: 'cell-checks', passed: true });
      }
      installLstmExperiment(source).enabled = true;
    }
    if (data.compareConv)
      convExperiment = installConvExperiment(
        await (await fetch(`${root}benchmark/conv-vector-original.wgsl`)).text()
      );
    if (data.threads) env.wasm.numThreads = data.threads;
    env.wasm.wasmPaths = `${root}models/kokoro/ort/`;
    if (data.profile)
      env.webgpu.profiling = {
        mode: 'default',
        ondata: (d) => logs.push({ method: 'gpu-profile', data: d })
      };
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
    globalThis.postMessage({ phase: 'loading' });
    const before = performance.now();
    const session = await InferenceSession.create(`${root}models/kokoro/onnx/model_compact.onnx`, {
      executionProviders: ['webgpu'],
      enableProfiling: !!data.profile
    });
    const loadMs = performance.now() - before;
    globalThis.postMessage({ phase: 'loaded', loadMs, adapterFacts, deviceFacts });
    const runs = [];
    const modes = data.comparePump
      ? [false, false, true, true, false]
      : [pumpReadbacks, pumpReadbacks, pumpReadbacks];
    if (data.compareConv) modes.splice(0, modes.length, true, true, true, true, true);
    let referencePcm;
    for (let i = 0; i < modes.length; i++) {
      if (convExperiment) convExperiment.enabled = i === 2 || i === 3;
      pumpReadbacks = modes[i];
      const sample = {
        warmup: i === 0,
        pumpReadbacks,
        unrolledConv: convExperiment?.enabled ?? false,
        start: performance.now(),
        api: {},
        dispatches: {},
        maps: [],
        submissions: [],
        uploadBytes: 0
      };
      passQueries = [];
      querySet =
        data.timestamps && gpuDevice.features.has('timestamp-query')
          ? gpuDevice.createQuerySet({ type: 'timestamp', count: 4096 })
          : null;
      active = sample;
      const output = await session.run(feeds);
      sample.elapsedMs = performance.now() - sample.start;
      active = null;
      if (querySet && passQueries.length) {
        const bytes = passQueries.length * 16;
        const resolved = gpuDevice.createBuffer({
          size: bytes,
          usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC
        });
        const readback = gpuDevice.createBuffer({
          size: bytes,
          usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
        });
        const encoder = gpuDevice.createCommandEncoder();
        encoder.resolveQuerySet(querySet, 0, passQueries.length * 2, resolved, 0);
        encoder.copyBufferToBuffer(resolved, 0, readback, 0, bytes);
        gpuDevice.queue.submit([encoder.finish()]);
        await readback.mapAsync(GPUMapMode.READ);
        const values = new BigUint64Array(readback.getMappedRange());
        sample.gpuPasses = passQueries.map((p) => ({
          labels: p.labels,
          milliseconds: Number(values[p.index + 1] - values[p.index]) / 1e6
        }));
        readback.unmap();
        readback.destroy();
        resolved.destroy();
        querySet.destroy();
        querySet = null;
      }
      const pcm = output[session.outputNames[0]].data;
      const digest = await crypto.subtle.digest(
        'SHA-256',
        new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength)
      );
      sample.pcmSha256 = Array.from(new Uint8Array(digest), (v) =>
        v.toString(16).padStart(2, '0')
      ).join('');
      if (convExperiment) {
        referencePcm ??= pcm.slice();
        if (referencePcm.length !== pcm.length)
          throw new Error('Convolution output length changed');
        let aa = 0,
          bb = 0,
          ab = 0,
          err = 0,
          max = 0;
        for (let k = 0; k < pcm.length; k++) {
          const a = referencePcm[k],
            b = pcm[k];
          aa += a * a;
          bb += b * b;
          ab += a * b;
          err += (a - b) ** 2;
          max = Math.max(max, Math.abs(a - b));
        }
        sample.comparison = {
          correlation: ab / Math.sqrt(aa * bb),
          normalizedRmse: Math.sqrt(err / aa),
          maxAbs: max
        };
      }
      sample.samples = pcm.length;
      sample.audioSeconds = pcm.length / 24000;
      sample.peak = 0;
      let sum = 0;
      for (const v of pcm) {
        if (!Number.isFinite(v)) throw new Error('Invalid PCM');
        sample.peak = Math.max(sample.peak, Math.abs(v));
        sum += v * v;
      }
      sample.rms = Math.sqrt(sum / pcm.length);
      if (sample.peak < 0.001 || sample.peak > 2) throw new Error('Invalid amplitude');
      sample.mapWaitUnionMs = unionMs(sample.maps);
      sample.apiHostMs = Object.values(sample.api).reduce((n, e) => n + e.hostMs, 0);
      runs.push(sample);
      globalThis.postMessage({
        phase: 'run',
        index: i,
        elapsedMs: sample.elapsedMs,
        mapWaitUnionMs: sample.mapWaitUnionMs,
        apiHostMs: sample.apiHostMs
      });
    }
    if (convExperiment && (convExperiment.replacedShaders !== 1 || !convExperiment.selectedPasses))
      throw new Error('Convolution replacement did not execute');
    if (data.profile) session.endProfiling();
    await session.release();
    await new Promise((r) => setTimeout(r, 100));
    globalThis.postMessage({
      done: true,
      cellChecks,
      shaders,
      pumpReadbacks,
      convExperiment,
      loadMs,
      adapterFacts,
      deviceFacts,
      threads: env.wasm.numThreads,
      crossOriginIsolated: globalThis.crossOriginIsolated,
      runs,
      logs
    });
  } catch (error) {
    globalThis.postMessage({ error: String(error), logs });
  }
};

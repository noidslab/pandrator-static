// Build only the optional benchmark worker; does not rebuild the live app.
import { cpSync, mkdirSync } from 'node:fs';
import { build, defaultClientConditions } from 'vite';
await build({
  configFile: false,
  publicDir: false,
  resolve: {
    alias: [{ find: /^onnxruntime-web$/, replacement: 'onnxruntime-web/webgpu' }],
    conditions: [...defaultClientConditions, 'onnxruntime-web-use-extern-wasm']
  },
  build: {
    outDir: 'dist/benchmark',
    emptyOutDir: false,
    lib: {
      entry: {
        worker: 'scripts/bench/gpu.worker.mjs',
        throughput: 'scripts/bench/throughput.worker.mjs',
        preprocessing: 'scripts/bench/preprocessing.worker.mjs',
        profile: 'scripts/bench/profile.worker.mjs',
        lstm: 'scripts/bench/lstm.worker.mjs',
        readback: 'scripts/bench/readback.worker.mjs'
      },
      formats: ['es'],
      fileName: (_format, name) => `${name}.js`
    }
  }
});

cpSync('tests/fixtures/kokoro-profile-input.json', 'dist/benchmark/profile-input.json');
cpSync('tests/fixtures/lstm-original.wgsl', 'dist/benchmark/lstm-original.wgsl');
cpSync('tests/fixtures/conv-vector-original.wgsl', 'dist/benchmark/conv-vector-original.wgsl');
cpSync('tests/fixtures/lstm-validation-inputs.json', 'dist/benchmark/lstm-validation-inputs.json');

// The benchmarks read whole files; the build ships the large ones in parts.
for (const file of ['onnx/model_compact.onnx', 'onnx/model_quantized.onnx', 'ort']) {
  cpSync(`public/models/kokoro/${file}`, `dist/models/kokoro/${file}`, { recursive: true });
}

// Optional experimental model: keep it outside the production model inventory.
if (process.argv[2]) {
  const root = 'dist/benchmark/models/kokoro';
  mkdirSync(`${root}/onnx`, { recursive: true });
  for (const file of ['config.json', 'tokenizer.json', 'tokenizer_config.json', 'voices', 'ort']) {
    cpSync(`public/models/kokoro/${file}`, `${root}/${file}`, { recursive: true });
  }
  cpSync(process.argv[2], `${root}/onnx/model_fp16.onnx`);
}

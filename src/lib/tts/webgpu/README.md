# Local WebGPU optimizations

Production FP32 WebGPU sessions use `device.mjs` through `loadLocalKokoro`.
The app passes an owned native GPUDevice using ONNX Runtime's public session
execution-provider option. Instance methods on that device, its buffers and
command encoders are decorated. Browser prototypes and vendor bundles are untouched.
WASM loading is unchanged. Disposal releases the model before destroying the device.

Enabled optimizations:

- Parallel LSTM reduction: Firefox and Chromium's two observed shader variants.
  One 32-lane workgroup per output replaces one lane per output; dispatch X is
  multiplied by 256. Floating-point summation order changes slightly.
- Four-accumulator convolution unroll: Firefox only, the exact tested vector shader.
  Operation order and dispatch are unchanged.
- Firefox readback wakeup: an empty queue submission every 4ms while MAP_READ
  is pending, capped at 500 submissions per mapping. Resolution, rejection,
  device loss and destruction clear timers. Remove after Mozilla bug 1870699
  is fixed and a short Firefox readback comparison confirms the fix.

Shader replacements require ORT **1.30.0** and an exact full-source match against
bundled WGSL fixtures. Unknown shaders/runtime versions use the original GPU
kernels. Unsupported transformed dispatch shapes fail explicitly. There is no
new CPU retry. Shader compilation/device failures follow existing app error handling.
The readback workaround is independent of the ORT version.

On runtime upgrades, keep JS/WASM aligned, capture new shaders with the opt-in
harness, review arithmetic and dispatch changes, and repeat short numeric/audio
comparisons before updating the guards. Do not loosen guards based on labels alone.
The benchmark imports production transformations so the math has one owner.
Original fixtures also remain in tests for historical experiments.

Earlier isolated RTX 3070/Firefox measurements: LSTM 2.652s -> 1.343s;
readback 1.090s -> 0.798s; convolution 0.805s -> 0.743s. These are separate
comparisons, not additive guarantees. See tests/gpu-lstm-experiment-20260928.json,
tests/gpu-lstm-followup-20260928.json and tests/gpu-readback-convolution-20260928.json.

Focused checks: webgpu-device.test.ts, kokoro-adapter.test.ts, tts-output.test.ts,
then build and run-firefox-warm-flow.mjs (two short production UI requests).
The first successful synthesis logs KOKORO_WEBGPU_OPTIMIZATIONS counters for
verification; the UI needs no additional settings.

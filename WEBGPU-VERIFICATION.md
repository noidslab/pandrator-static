# WebGPU hardware verification — 2026-09-26

**PASS on Windows Edge 154.0.4258.37 and NVIDIA GeForce RTX 3070.** This
closes G05's hardware check for this configuration. It does not replace the
earlier full-suite results or the outstanding human listening checks.

The production worker uses Kokoro 1.2.1 and
`onnx-community/Kokoro-82M-v1.0-ONNX` at revision
`1939ad2a8e416c0acfeecc08a694d14ef25f2231`, voice `af_heart`, 24 kHz.
The GPU path requests FP32 and `device: 'webgpu'`; the bundled Transformers.js
maps that to ONNX Runtime's WebGPU execution provider. Forced WASM uses Q8.

## Observed execution

Both backends synthesized the same short paragraph in fresh workers. The
test instruments real browser GPU calls without replacing inference or audio.
It rejects software adapters, silent backend changes, non-finite/silent PCM,
uncaptured GPU errors and device loss.

| Measurement           | WebGPU FP32 |  WASM Q8 |
| --------------------- | ----------: | -------: |
| Model initialization  |    5,607 ms | 2,667 ms |
| Synthesis             |    4,783 ms | 7,820 ms |
| Audio duration        |     5.725 s |  5.700 s |
| GPU devices requested |           1 |        0 |
| Compute dispatches    |       2,088 |        0 |
| Queue submissions     |         650 |        0 |
| Peak amplitude        |      0.5505 |   0.4967 |
| RMS amplitude         |     0.07056 |  0.06973 |

Edge identified the adapter as NVIDIA / Ampere with
`isFallbackAdapter: false`; `nvidia-smi` identified the RTX 3070 and Windows
driver 581.57. There were no uncaptured GPU errors or device losses.
Cross-origin isolation was enabled. These are short cold-worker samples,
not throughput benchmarks. ONNX Runtime warned that some operators remain
on CPU (including shape-related operations); GPU acceleration does not mean
every operation runs on GPU. This is consistent with the
[ONNX Runtime execution-provider architecture](https://onnxruntime.ai/docs/execution-providers/).

The exact observations and source/build hashes are in
[`tests/webgpu-hardware-20260926.json`](tests/webgpu-hardware-20260926.json).

## Defects found and corrected

- The capability panel reported support from `navigator.gpu` alone. It now
  probes an adapter with the same high-performance preference as inference,
  and distinguishes adapter availability from successful inference.
- A failed initial GPU session poisoned Kokoro's cached session promise.
  Recovery depended on the text containing `[webgpu]`. A deliberately invalid
  FP32 model reproduced failure with `ERROR_CODE: 7` / protobuf parsing error.
  The client now restarts the worker for GPU synthesis failures, retries WASM
  once, retains the explanation, and avoids repeating the broken GPU attempt
  on subsequent requests. Cancellation does not trigger this retry.
- A requested `webgpu-fp32` run that fell back to WASM could be stored as FP32.
  Take metadata and generation events now derive precision from the backend
  that returned the audio.

After the fix, the same injected GPU initialization failure produced real
WASM audio through the UI: 6.275 s, peak 0.5458, RMS 0.06912. A second preview
also passed; only one failed GPU model load occurred across both requests.
Only the GPU model response was damaged; CPU weights and synthesis were real.

## Reproduce

From this project directory, with a hardware-capable browser:

```sh
npm ci
npm run build
npm run test:webgpu
```

The default test launches Playwright Chromium. On a host where that browser
cannot access the GPU, launch native Chrome or Edge with an **isolated test
profile** and a loopback remote-debugging port, then connect:

```sh
TTS_CDP_ENDPOINT=http://127.0.0.1:9225 npm run test:webgpu
```

The recorded run used native Windows Edge with `--headless=new`,
`--remote-debugging-port=9225`, and a dedicated temporary `--user-data-dir`;
no flags forced a software adapter or bypassed GPU support checks. Windows
Node 22.16.0 ran `scripts/run-webgpu.mjs` against the WSL checkout through its
UNC path. The script served the built files on Windows loopback port 4518.
It can also use an existing production static server via `TTS_ORIGIN`.
Service workers are blocked in this test so network instrumentation remains
deterministic; offline behavior belongs to the existing offline suite.

Additional focused checks run for these changes:

```sh
npm run check
npm run lint
npm run test:unit -- tests/unit/backend-selection.test.ts tests/unit/tts-client.test.ts tests/unit/kokoro-adapter.test.ts
npm run test:integration -- tests/integration/generation.test.ts
```

The production build passed with its existing chunk-size, dynamic-import and
Pyodide browser-externalization warnings. Other GPUs/browsers, full-book GPU
endurance, offline GPU operation and human audio quality were not verified
in this follow-up. The full browser suite and native Python suite were not
rerun; no Python or document-import behavior changed.

## Public runtime adapter requalification (2026-09-26)

After removing bundled-source patches and the global fetch resolver, the current
production build passed the same hardware/forced-WASM/failure-recovery runner.
[Recorded source/build hashes and measurements](tests/static-runtime-hardware-20260926.json)
identify `tts.worker-DZcqpsMi.js` and `local-kokoro-CW2vetqV.js`.

Edge 154.0.4258.37 on the RTX 3070 produced 5.725 s of WebGPU audio with 2088
compute dispatches, 650 queue submissions and no GPU errors/device losses.
Forced WASM produced 5.7 s with zero GPU activity. Damaged GPU-model recovery
produced 6.275 s through WASM, and the following preview retained that backend.
ONNX still assigns some shape operations to CPU; this is hardware GPU inference,
not a claim that every operation runs on the GPU. Human listening remains separate.

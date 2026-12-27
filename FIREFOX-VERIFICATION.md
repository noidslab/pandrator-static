# Firefox WebGPU audio regression

2026-09-27, Windows Firefox 156.0.1, RTX 3070. The user's typed sentence was
`eyo whats up buddy bopy.` with af_heart and WebGPU/fp32. This report qualifies
GPU synthesis and the typed-text Generate flow, not every Firefox workflow.

## Failure and correction

The previous ONNX Runtime Web `1.22.0-dev.20250409-89f8206ba4` JSEP provider
produced extreme finite values in Firefox (reported peak 5,338,938.5; reproduced
peak 36,189,448). Normalizing those values concealed corrupted inference as a
completed take. The separate output validity guard now rejects that corruption.

The actual Firefox GPU fix is the **native WebGPU provider in ORT 1.30.0**.
The same model, voice and input tokens produce normal speech with this runtime.
The application pins ORT and its common Tensor API, maps Transformers' import to
ORT's public `webgpu` entry, and stages the matching Asyncify module/binary.
The graph still includes normal CPU shape operations, as reported by ONNX;
this is not a whole-model WASM retry. No model bytes or narration text changed.

Firefox hides adapter architecture. The old runtime has an Ampere-specific
convolution optimization exception, but disabling that optimization alone did
not fix the failure. A different tensor layout also failed. Therefore this
report attributes the working correction to the provider/runtime replacement,
not to an unproven individual kernel diagnosis. There are no production
minified-source patches, GPU identity spoofing or browser preference changes.

## Repeatable hardware check

```sh
FIREFOX_EXECUTABLE='/path/to/firefox' npm run test:firefox-gpu
```

Run with native Node on Windows to use native Firefox and its GPU. A separate
visible Firefox window/profile is created and closed automatically; existing
profiles are not accessed. Headless Firefox on this host blocks WebGPU, so it
cannot establish hardware correctness. Optional `FIREFOX_AUDIO_OUTPUT` saves
the test WAV for listening or independent recognition.

The harness instruments actual worker dispatches, fails on CPU fallback, saves
unmodified synthesized samples when requested, and then runs typed text through
Import -> Generate in the UI. The exact-text result was 52,800 samples at 24 kHz,
peak 0.607641, 2,654 dispatches and 686 submissions, with zero GPU validation
errors. A temporary independent Whisper tiny.en recognizer recovered the spoken
sentence with spelling differences. Recognition is additional evidence, not a
replacement for human listening or the original release listening gates.

Source/build hashes and metrics are in
[firefox-webgpu-20260927.json](tests/firefox-webgpu-20260927.json).

## Updating an existing localhost session

The app uses a waiting service worker. Load localhost once to fetch the update,
then close all tabs for that localhost origin and reopen it. Keep Quality on
`auto` or `WebGPU fp32`; select Listen -> Regenerate to replace a previously
saved crackling take. Existing project data is preserved. Audio already saved
by the faulty runtime cannot be repaired merely by playing it again.

## Compatibility checks

Production build, Svelte types, ESLint/Prettier and staged asset integrity passed.
`npm test`: 130 unit, 20 Python/WASM parity and 89 integration tests passed;
one opt-in long soak skipped. The six focused Chromium offline, corruption
recovery, cancellation and subpath workflows passed (5.9 minutes). Edge hardware
GPU/CPU/recovery and CPU cold/warm reuse checks also passed with the new runtime.

## Reviewed speech and speed follow-up

The hardware command now also applies a pronunciation replacement in Review,
previews that saved speech text at 1.5×, and runs full generation using the same
settings. The new run passed entirely on WebGPU. Independent recognition of the
preview recovered “Hello, my friend. Welcome to the garden.” Evidence is in
[reviewed-speech-20260927.json](tests/reviewed-speech-20260927.json); earlier
source hashes above describe the preceding runtime fix.

## Small GPU-utilization audit — 2026-09-27

[Recorded measurements](tests/firefox-gpu-utilization-20260927.json).

Four requests for the same 141-character passage took **24.5 s total**, including
the first engine load. Each generated **8.75 s** of real audio. Warm synthesis
was **2.846 / 2.732 / 2.694 s** (about **3.2× realtime**), with zero model reloads.
Every request executed **4,298 GPU compute dispatches**. Warm requests used 290
queue submissions each; no GPU errors or CPU fallback occurred.

Native Windows `GPU Engine(*)/Utilization Percentage` counters were filtered to
the isolated Firefox process tree rooted at PID **6300**. Its active GPU process
was PID **16040**, physical GPU 0 / engine 10 / **Graphics_1**. Interior warm
samples measured **70.2–89.0%**, averaging **80.1%**. The engine dropped to **0%**
after work finished. A native `Win32_VideoController` query identified the
**NVIDIA GeForce RTX 3070**; Firefox hid the adapter identity strings.

This is process-specific OS evidence, rather than an inference from overall GPU
load or the app's backend label. Windows exposes separate GPU engines; the graph
being watched matters ([Microsoft's explanation](https://devblogs.microsoft.com/directx/gpus-in-the-task-manager/)).

The app's adapter probe already requests `high-performance`, and the pinned
Transformers runtime also sets ONNX WebGPU's power preference to
`high-performance`. The model session stays warm. No production tuning change was
needed: this small workload shows substantial GPU use, not a GPU-selection or
utilization-cap problem. It does not establish globally optimal throughput, and
100% utilization is not a required correctness target. Model loading and work
between inference calls need not keep the GPU busy.

For this short check, run native Windows Node with `FIREFOX_EXECUTABLE` and
`GPU_AUDIT_OUTPUT` set, then `npm run test:firefox-gpu-audit`. It uses the existing
production build and an isolated browser, closes the browser/server afterward,
and saves raw process counters outside the repository. No book run is required.

# Performance and narration defaults

## Two screens, earlier loading and faster saving (December 25, 2026)

Windows Edge / RTX 3070, production build, _Dr. Jekyll and Mr. Hyde_ (910
passages) or part of _Dracula_, one run each. Times are to the first sound heard,
from a script that reacts at once; every second a person takes comes off the wait.

| What happens                                              | First sound after |
| --------------------------------------------------------- | ----------------: |
| New visit: book dropped, Play pressed the moment it opens |             9.5 s |
| New visit: Play pressed 6 s after the book opened         |             1.5 s |
| Later visit: dropped 4 s after opening the dialog, Play   |             4.1 s |
| Other voice of the same engine while playing              |         0.8-1.3 s |
| Voice of the other engine while playing (loads its model) |         3.7-4.1 s |
| Jump to a chapter that is not recorded yet                |         0.9-1.1 s |

Model files came from this computer, so a first download is not included.

Saving 22 minutes of audio took 4.8 s as M4B and 4.6 s as MP3 (about 280x real
time); 33 minutes took 6.2 s as M4B. MP3 packets are written to disk 1 MB at a
time: one write per packet took 57 s for the same 33 minutes.

- AAC runs in up to eight encoders on parts of three minutes, cut where both sides
  are silent. The joined file decodes to the same length as one made in one piece,
  with exact silence at every cut. MP3 frames share bits, so it is encoded whole.
- The browser's own AAC encoder is not used: Edge on Windows reports support, then
  refuses 24 kHz, which made M4B fail there.

## Where Phonon's time goes (December 26, 2026)

Firefox 162 on an RTX 3070 that other programs were also using, short passages of
6 to 7 s of audio, one short run each. GPU time is the GPU's own clock
(`timestamp-query`).

| 30 passages, models already loaded | Real time | GPU calculating |
| ---------------------------------- | --------: | --------------: |
| 1 worker (first and last run)      |      113x |             89% |
| 2 workers                          |      122x |             96% |
| 3 workers                          |      122x |             96% |

Each further worker takes about 5 s to load, so Phonon now always uses one.
The whole pipeline with saving ran at about 100x with the GPU calculating 82% of
the time. Handing the worker several passages at once was tried and removed: 48
passages took 3.05 s instead of 2.96 s. While it speaks, Windows lists the work
under the GPU engine `Graphics_1`, at 91 to 100%, not under `3D`.

**Advanced** shows the same split for the last run (`src/lib/jobs/time-spent.ts`).
Only Phonon reports GPU time; other engines show speaking as one part.

## Phonon 31M as a third engine (December 26, 2026)

The built speech worker in Edge on an RTX 3070 that other programs kept about 30%
busy; four short passages, one run, so treat it as a rough figure.

| Passage                        | Audio per second of work |
| ------------------------------ | -----------------------: |
| 4.2 s, first after loading     |                    39.3x |
| 8.6 s (`ph_hugh`)              |                    84.6x |
| 13.7 s (`ph_delia`, new voice) |                    82.8x |

Loading took 2.0 s from a local server. Changing speed restarts the model: 0.8 s.
On the CPU, one thread, it ran at about 2x.

Firefox 162 was at first far slower: it notices finished GPU work only about every
100 ms, and Phonon waits for a result after every 0.64 s of audio. A real book ran at
17.8x. Empty submissions while a result is awaited fix it, as for the other engines.
Same card and passages, a temporary profile, while another Firefox was converting:

| Passage           | Before | After |
| ----------------- | -----: | ----: |
| 8.7 s (`ph_hugh`) |  10.2x | 57.6x |
| 14 s (`ph_delia`) |   9.0x | 69.7x |

Loading takes 5.4 s in Firefox, and changing speed about as long.

Loudness over 12 voices averaged -19.7 dB RMS against -20.3 dB for six Kokoro
voices on the same text, so no gain is applied. Speed was measured on two voices,
two readings each: 0.80x at `duration_delta` 0.45 and 1.40x at -0.45, with no
change beyond either. Whisper base.en transcribed one passage from each of the 12
voices with two wrong words in all. None of this says how natural a voice sounds.

## Supertonic 3 replaces Supertonic 2 (December 25, 2026)

Same four models, inputs and voice names; the refinement network is twice the
size and the upstream default is 8 steps instead of 5. The files grew from 260 to
401 MB. Both versions ran in the app's own engine code on an RTX 3070 in Edge,
four passages per pass, one run per voice.

| Version, steps | Audio per second of work (`st_f1`, `st_m1`) |
| -------------- | ------------------------------------------- |
| 2, 5 steps     | 95.9x, 113.9x                               |
| 3, 5 steps     | 59.2x, 66.6x                                |
| 3, 8 steps     | 46.9x, 46.8x                                |

Word errors on 36 novel passages (1,190 words, Whisper base.en), same two voices:
version 2 at 5 steps 1.9% and 2.0%, version 3 at 8 steps 1.4% and 1.9%. Words left
out fell from 11 to 5 over both voices. The gap is close to the spread between
runs. Neither number says how natural a voice sounds.

Version 3 is 1-2 dB louder and its peaks are higher: `st_m2` reached 1.26 at the
old gain of 1.6. The gain is now 1.3, and a passage that would still clip gets less.

Saved audio records the model revision, so passages spoken by version 2 no longer
count as recorded and are spoken again.

## Supertonic 2 as a second engine (December 25, 2026)

Kept for comparison; the app now ships version 3.

Edge on an RTX 3070 that other programs kept 65-99% busy, so treat these as the
slow end. The two engines ran back to back in the built app on _Dracula_, one GPU
worker, 18 s windows after warm-up, one run each.

| Voice              | Audio per second of work | Time per passage |
| ------------------ | -----------------------: | ---------------: |
| Kokoro `af_heart`  |                     7.1x |         1,287 ms |
| Supertonic `st_f1` |                    58.6x |           180 ms |

- Shared GPU passes: over 24 passages of varied length, one at a time gave 32.7x
  and four at a time 52.5x (alternating order, same session). One passage needs
  about 344 queue submissions, each of which waits behind other GPU programs.
- Before shared passes the app reached only 13.5x with the GPU 99% busy. An
  earlier figure of 68x repeated one sentence on a quieter GPU.
- New passage lengths do not cause recompilation: 4 shaders in 14 passages.
- First audio took 7-8 s for both engines; most of it is loading the model.

Accuracy was measured by transcribing the audio (Whisper base.en) of 36 passages
from four novels, 1,181 words. The transcriber's own mistakes are included.

| Setting                             | Word errors, each run   |
| ----------------------------------- | ----------------------- |
| Kokoro                              | 1.2%                    |
| Supertonic, one at a time, 5 steps  | 2.1%, 3.4%              |
| Supertonic, four at a time, 5 steps | 2.6%, 2.1%              |
| ... 8 steps / 12 steps              | 2.5% / 2.9%             |
| ... noise scaled to 0.8 / 0.6       | 2.7%, 1.7% / 2.0%, 2.4% |
| ... duration 8% longer              | 3.9%, 2.2%              |

Supertonic drops or slurs a word more often than Kokoro, and which one varies with
the random start. No setting beat that spread, so the upstream defaults stay.
**Record again** therefore gives a new reading of a passage.

## Background saving and smaller GPU model (December 24)

Each lane now saves a finished passage while the next one is synthesized, and
progress is counted incrementally instead of rereading the whole book after every
save. Storage is scanned when a run starts and before it ends.

Windows Edge / RTX 3070 (shared with other work), production build, one worker,
_Dracula_ as plain text (5,583 passages), 20 s window after warm-up, one run each:

| Version | GPU wait between passages | Per 100 input tokens, overall | Synthesis per 100 tokens |
| ------- | ------------------------: | ----------------------------: | -----------------------: |
| Before  |                    111 ms |                        474 ms |                   394 ms |
| After   |                      3 ms |                        411 ms |                   396 ms |

The gain grows with book length: a 910-passage book showed no difference beyond
noise. With a simulated voice in Chromium, preparing to resume a 3,300-passage
book took 0.25 s instead of 5.4 s.

`model_compact.onnx` (219 MB) against the original FP32 file (326 MB) on the same
GPU: equal sample count, 62 dB signal-to-difference ratio, 715–726 ms against
729–759 ms warm for the 138-token fixture.

## One to four workers (September 28 UI follow-up)

Generation options now offer 1–4 GPU workers, defaulting to one. Three and four
are experimental. A bounded native Firefox 156 / RTX 3070 production-UI check
used the same four 44-token passages (12.3s total audio), starting cold each time:

| Workers | Total elapsed | Max simultaneous requests |
| ------- | ------------- | ------------------------- |
| 1       | 17.17s        | 1                         |
| 2       | 25.69s        | 2                         |
| 4       | 42.65s        | 4                         |

All requests used WebGPU with the production shader/readback optimizations.
Audio lengths and peaks matched. Reload retained the worker choice; starting
again reused saved takes. Extra model loading/compilation dominates this short
case. These numbers do **not** establish steady-state long-book throughput;
background GPU load was uncontrolled. Keep one worker unless a warmed-up run on
your device demonstrates a benefit. No full-book test was run.
[Measurements](tests/gpu-worker-counts-20260928.json).

## Production integration (September 28)

The parallel LSTM kernel, Firefox convolution unroll, and Firefox readback wakeup
are now enabled for FP32 WebGPU generation and previews. They use an app-owned
GPU device through the public ONNX session option; no vendor bundles are patched.
See [adapter maintenance notes](src/lib/tts/webgpu/README.md) for exact-source
and runtime-version guards, cleanup, and removal of the browser workaround.
Historical experiment sections below describe their status at measurement time.

A two-request production Firefox 156 check confirmed all three paths ran and the
same worker/model was reused. The warm request generated 73,800 samples (3.075s)
in 422ms: 7.29× audio real time, or 104.3 input tokens/s. Cold loading took 5.965s
and first synthesis/compilation took 8.886s. These short measurements are not a
whole-book throughput guarantee. [Production evidence](tests/gpu-production-integrated-20260928.json).

By default the app uses one lazy Kokoro worker per tab for previews and generation. Leaving
a completed preview no longer destroys the model and its compiled GPU shaders.
Cancellation is scoped to a run: closing a queued preview leaves active generation
alone, and canceling an active request restarts only the worker while retaining
unrelated queued requests. Cache/asset changes still invalidate the worker.

## Sustained generation: September 28 follow-up

Generate now offers **Parallel GPU generation (uses more memory)**. It is off by
default: enabling it starts a second FP32 WebGPU model for that run, with at most
two passages in flight. The second model is disposed when the run ends. Saved
takes and request signatures do not depend on worker count, so enabling this
option on Resume does not regenerate completed passages. CPU quality always uses
one worker. Parallel mode requires WebGPU and does not retry on CPU; GPU worker
failures stop the run while retaining already published audio.

The two lanes overlap synthesis with the other lane's saving work. They can finish
out of order; exports still follow the book's passage order. Progress updates are
serialized, both lanes settle before releasing the generation lock, and aborts
cancel both run-owned requests. No whole-book PCM queue is created.

A bounded comparison on native Firefox 156.0.1, with user generation paused:

| Same work, after warmup                 | Mean wall time | Audio produced / wall time |
| --------------------------------------- | -------------: | -------------------------: |
| Two 136-character passages, one worker  |        4.377 s |                      3.85× |
| Two 136-character passages, two workers |        3.668 s |                      4.59× |

That is **16.2% less time / 19.3% more throughput** in this short synthetic test,
not a whole-book guarantee. Each condition ran twice; both produced 16.85 seconds
of audio with matching sample counts, peaks and RMS per passage. Numerical checks
do not replace listening qualification. Extra model startup makes parallel mode
less attractive for tiny jobs, and extra memory or GPU contention can negate its
benefit on other hardware. [Raw measurements](tests/gpu-throughput-20260928.json).

The same text as three short sentences averaged 3.219 s versus 2.165 s as one
paragraph (about 33% less time, with slightly different pauses/output duration).
The importer already combines short sentences where its boundary rules permit,
so this experiment did **not** justify changing segmentation defaults or merging
existing recordings.

Generate now displays actual audio seconds saved per wall-clock second for the
current run, excluding reused takes. Expand **Where the time goes** for model
loading, synthesis, and saving. These worker-time totals may overlap in parallel
mode; they are not additive wall-clock phases. Startup is included in the rate.

The Generate panel also shows **Kokoro tokens/s**, input tokens processed this run,
and elapsed time. Tokens are counted from the actual model input IDs (phonemes and
boundary tokens), not estimated from characters or an LLM tokenizer. The run rate
divides tokens belonging to newly saved passages by elapsed wall time, including
startup and saving, and uses one denominator for both parallel workers. Metrics
update after each saved passage. Details include the last saved passage's tokens/s
during synthesis alone. Missing token measurements display a dash rather than a
partial or invented rate; resuming starts fresh run metrics and excludes reused takes.

Reproduce the isolated comparison with `node scripts/build-gpu-benchmark.mjs`,
then the PowerShell runner's `-Throughput` option. The `-ParallelFlow` option tests
four short passages through the production UI (build first), checks two concurrent
WebGPU workers and validates saved-take reuse. Both are explicitly opt-in.
The production check passed: two workers, four WebGPU results, unchanged 24 kHz
output, two warm requests with zero model-loading time, persisted option and no
new synthesis when restarting the completed job.
[Production evidence](tests/gpu-parallel-flow-20260928.json).

Validation for this change: `npm run check`, `npm run lint`, `npm run build`,
17 TTS client unit tests, 20 generation integration tests, the short
`review-speech.spec.ts` browser test, and the native Firefox comparisons above.
Parallel integration cases cover out-of-order completion, the two-request bound,
pause, edited text, superseded run tokens and waiting for both lanes before
releasing the lock after an exception. No full book or soak was run.

## Measured improvements

- Native Windows Firefox 156.0.1, same local GPU setup as the earlier RTX 3070
  qualification: two real production-UI requests for a 39-character sentence.
  First preview: 6,709 ms initialization plus 12,590 ms synthesis. After navigating
  to Generate: **0 ms initialization, 1,215 ms synthesis**, one worker total,
  WebGPU for both requests, 73,800 samples each at 24 kHz. These are cold-versus-warm
  observations, not a claim that steady-state GPU kernels are sixteen times faster.
  The short Chromium speech test was also running on the host during this check.
  Evidence: [production GPU flow](tests/gpu-warm-flow-20260927.json).
- Review indexes passages by chapter once. A 4,000-passage lookup microbenchmark
  reduced 16,000,000 full-list visits to 4,000 indexing visits, with identical
  results. See [measurements](tests/review-index-performance-20260927.json).
  This measures lookup work, not end-to-end browser rendering.
- Collapsed chapters have no passage controls mounted. Expanded chapters start at
  50 passages with a Show next control. PDF page filtering opens chapters with
  matching passages. Review and Listen use replaceable snapshots without making
  every stored record reactive; Listen also indexes takes once.
- Durable generation progress still reads current database records after every
  commit. Only unchanged request signatures are cached within the run, avoiding
  repeated text hashing. Text, revision, pronunciation and voice changes invalidate
  their entry. Saved completion and audio are never inferred from this cache.

## Default narration scope

Recognizable publishing-information, contents, index, bibliography, reference and
book-information headings are skipped by default. The original text and existing
recordings remain intact. Review's Narrate checkbox overrides the default and
persists across reloads. Introductions, forewords, prologues and ambiguous titles
remain included. Unlabelled front matter is not guessed from prose.

Generation, audio exports and subtitles use the same chapter selection. Import's
voice preview starts with an included passage. Plain-text exports retain the full
reviewed source. Splitting a chapter preserves its inclusion choice; merging two
chapters with different choices requires making those choices agree first.

## GPU experiments and quality

### CUDA and preprocessing follow-up (September 28)

No production behavior changed in this experiment. The user explicitly kept other
GPU work running; these are **contended observations**, not controlled capacity
measurements. The same existing FP32 ONNX weights, af_heart voice, speed 1, and
138 input IDs were used for the directly compared 136-character passage.

| Warm measurement                          |    Time | Audio / wall time |
| ----------------------------------------- | ------: | ----------------: |
| CUDA, same pretokenized passage           | 0.448 s |             18.8× |
| Firefox WebGPU, same pretokenized passage | 2.681 s |             3.14× |

CUDA ran under WSL on the RTX 3070 with ONNX Runtime GPU 1.24.1, TF32 disabled,
one warmup and two timed calls (not PyTorch). Profiling was enabled and confirmed
5,850 CUDA node executions across the three calls, alongside 1,143 CPU node
executions. Session creation took 1.64 s and is excluded from the warm rates;
preprocessing is excluded on both sides of the table. The CUDA calls each produced
202,200 finite samples at 24 kHz, matching the WebGPU output length. Numerical
validation is not listening qualification. Different runtime versions/platforms
and concurrent GPU work limit precise attribution; the observed gap was about 6×.
[CUDA evidence](tests/cuda-quick-20260928.json).

Two short paragraphs were then tested twice per condition in Firefox 156.0.1,
with reversed order on the second pass:

| WebGPU condition                      | Mean time for both paragraphs |
| ------------------------------------- | ----------------------------: |
| Normal preprocessing                  |                       5.572 s |
| Cached input tokens                   |                       5.474 s |
| Prepare next passage during synthesis |                       5.643 s |

The cache result is only 1.75% less time, within the observed variation under
contention; it also excludes the initial 92 ms cache-fill cost. Normal warm
preprocessing took 18.5–82.2 ms per passage, compared with roughly 2.7–2.8 s total.
Preparing ahead was about 1.3% slower in this sample. Neither result justifies a
production preprocessing change. Caching also cannot skip first-use preprocessing
for unique book text.

A final two-row input probe was rejected by ONNX Runtime: input_ids dimension 0
was 2, expected 1. True batching requires a different export and shape/quality
validation; increasing worker concurrency does not change this model restriction.
[WebGPU evidence](tests/gpu-preprocessing-20260928.json).

Reproduction: `node scripts/bench/prepare-cuda-input.mjs`, then
`scripts/bench/cuda-quick.py` in an isolated environment with `onnxruntime-gpu`
1.24.1, NumPy and compatible CUDA 12/cuDNN 9 libraries. The tested library pins
were cublas 12.8.4.1, cudnn 9.10.2.21, runtime 12.8.90, nvrtc 12.8.93,
curand 10.3.9.90, cufft 11.3.3.83 and nvjitlink 12.8.93. No app dependency changed.
Build optional workers with `node scripts/build-gpu-benchmark.mjs`, then use the
PowerShell runner's `-Preprocessing` switch. The runner has a two-minute total
watchdog. An initial harness stalled before returning measurements and was stopped;
the recorded successful run removed its browser-to-host callback mechanism.

### Earlier precision/layout experiments

Short tests used the pinned Kokoro weights and ORT 1.30.0, in isolated Firefox
workers. There was no CPU-backend retry in these experiments. They are opt-in,
not CI jobs or part of the shipped app.

- FP32 baseline: ~2.48 s warm synthesis for 8.75 s of audio; 4,298 compute
  dispatches/request. [FP32/Q8 evidence](tests/gpu-model-comparison-20260927.json).
- Q8 on WebGPU: ~24.49 s warm for 8.65 s of audio, substantially slower. Rejected.
- NHWC layout: ~2.50 s warm, no material improvement; not adopted.
- Stock FP16: Firefox failed to compile the Clip shader.
  [Failure](tests/gpu-fp16-comparison-20260927.json).
- An isolated, checksum-pinned FP16 experiment kept Clip and two Pad operations
  in FP32. It ran in ~1.74 s warm but returned 65,529 non-finite samples and silence
  elsewhere. **Rejected; not installed or offered in the app.**
  [Failure evidence](tests/gpu-mixed-comparison-20260927.json).

FP32 remains the production GPU model. Audio remains at Kokoro's native 24 kHz;
post-generation resampling to 16 kHz would reduce storage but not inference work.
Numba would not accelerate the JavaScript/ONNX WebGPU path, so it was not added.
Graph capture was not enabled: this graph has dynamic shapes and CPU-assigned
operations; ONNX Runtime's WebGPU capture requires compatible static shapes and
GPU execution. See [ORT performance guidance](https://onnxruntime.ai/docs/tutorials/web/performance-diagnosis.html).

## Focused checks and reproduction

```sh
npm run check
npm run lint
npx vitest run tests/unit/tts-client.test.ts tests/unit/signature-cache.test.ts tests/unit/narration-scope.test.ts
npx vitest run --config vitest.integration.config.ts tests/integration/generation.test.ts tests/integration/review.test.ts tests/integration/boundaries.test.ts
npm run build
PANDRATOR_TEST_PORT=4531 npx playwright test tests/e2e/review-performance.spec.ts tests/e2e/review-speech.spec.ts
node scripts/bench/review-index.mjs
```

The dedicated browser port avoids reusing an unrelated or stale local server.
No full-book or long soak test is required for these changes.

For the two-request production Firefox check, run
`scripts/run-firefox-gpu-benchmark.ps1 -NodeExe <Windows-node.exe> -WarmFlow` from
Windows PowerShell. Results go to ignored `bench-results/`, separately from
Playwright's disposable test output. Hardware/browser results are observations on
this host, not guarantees for all devices. The deployed Cloudflare site has not
been tested.

Experimental model tools are under `scripts/bench/`. They are never invoked by
`npm run build`. `build-gpu-benchmark.mjs` adds a benchmark worker to `dist/benchmark`
only when explicitly run. A normal production build removes that experiment.

## WebGPU bottleneck profile (2026-09-28 local time)

A short native Windows Firefox 156 / ORT 1.30.0 FP32 run used the same 138 input
IDs and af_heart voice as the CUDA comparison, producing 8.425 seconds of valid
audio. League was allowed to remain running; this is not an idle-machine
benchmark. Each successful measurement used one warmup and two warm requests.

[Retained counters and grouped timestamps](tests/gpu-profile-20260928.json):

| Measurement                                                    | Warm result                     |
| -------------------------------------------------------------- | ------------------------------- |
| Lightweight counters, no runtime profiling                     | 2.697–2.744 s/request           |
| Compute-pass timestamps, read once after inference             | 2.439–2.477 s/request           |
| Total timestamped compute-pass duration                        | 1.811–1.825 s                   |
| Passes containing LstmCell (including state-copy mixed passes) | 1.362–1.373 s                   |
| Conv2dMM + Transpose passes                                    | 0.300–0.301 s                   |
| GPU dispatches                                                 | 4,232, including 2,054 LstmCell |
| Queue submissions / CPU-visible readbacks                      | 286 / 5                         |
| Readback wait, counter-only run                                | 2.349–2.413 s                   |
| Synchronous WebGPU API call time, counter-only run             | 29–35 ms                        |

**The main measured hotspot is the WebGPU LSTM path:** about 75% of GPU
compute-pass time and 56% of timestamp-instrumented request time. These are pass
durations, not exact per-node timings. The 1,683 warm compute passes all had
timestamps. Five readbacks total only about 1.62 MB; their wait includes preceding
GPU execution and scheduling, so it must not be described as time spent copying
1.62 MB. Readback wait overlaps the GPU timings and must not be added to them.
Remaining wall time cannot be attributed solely to CPU fallback from this probe.

The [upstream WebGPU LSTM implementation](https://github.com/microsoft/onnxruntime/blob/main/onnxruntime/core/providers/webgpu/rnn/lstm.cc)
uses a cell-step shader with loops over input and hidden dimensions. Together
with our measured dispatch count and timestamp hotspot, this makes a more
efficient LSTM kernel the next targeted experiment: parallel reductions and/or
precomputed input projections, with numerical/audio validation. This would be
runtime/model work, not a UI or phoneme-cache change. No speedup is promised and
no runtime optimization was installed by this profiling task.

Full runtime profiling was intrusive: one attempt timed out; another reported a
30.45 s warm request before reaching the 90 s request limit. Those timings are
excluded. The successful probe instruments public WebGPU methods in an isolated
worker, with runtime profiling disabled. Optional GPU timestamps are resolved
once after each synthesis, outside reported synthesis wall time. Browser
scheduling, instrumentation, and competing GPU work can affect all timings;
the faster timestamp run is not evidence that timestamps improve performance.

Reproduce after a normal app build/staging (never rebuild the app during active
generation):

```sh
node scripts/build-gpu-benchmark.mjs
```

Then use Windows PowerShell:

```powershell
.\scripts\run-firefox-gpu-benchmark.ps1 -NodeExe <Windows-node.exe> -Profile -OutputName gpu-profile.json
```

Only optional benchmark assets are built; the live app is not rebuilt.
The isolated runner has a 90-second request timeout and a two-minute outer limit.

## Experimental parallel LSTM kernel (2026-09-28 local time)

The isolated replacement **nearly doubled warm generation throughput** for the
same 138-token / 8.425-second passage. It is not enabled in the app.
[Results and validation](tests/gpu-lstm-experiment-20260928.json).

| Variant       | Warm runs        | Mean     | Audio seconds per wall second |
| ------------- | ---------------- | -------- | ----------------------------- |
| Original FP32 | 2,656 / 2,648 ms | 2,652 ms | 3.18                          |
| Parallel FP32 | 1,345 / 1,341 ms | 1,343 ms | 6.27                          |

That is 1.97x throughput, or 49.4% less generation time. Each variant had a
warmup; timed calls alternated in original/parallel/parallel/original order in
the same session. Background GPU work was permitted. This is a short,
one-passage result, not a broad hardware or full-book benchmark.

The original cell shader assigns each output to one thread. The replacement
assigns 32 threads to an output, distributes input and recurrent dot products
across those threads, and combines their four gate sums using shared memory.
It retains FP32, the original weights, activation functions, state updates, and
sequence dependencies. Dispatch dimensions change to match the new assignment.
Precomputed input projections and reduced dispatch counts were not implemented;
this result comes from parallelizing the cell calculation alone.

Four deterministic cell cases cover input/hidden sizes 512/128, 512/256, 256/512,
and 37/33, both direction indices, a nonzero timestep, and output/state buffers.
The odd dimensions check partial groups. Maximum absolute difference from the
original GPU cell was 5.37e-7; both variants stayed within 2.93e-6 of an
independent JavaScript reference (acceptance limit 1e-5). These are synthetic
cell cases, not captured activations or a long recurrent stability test.

A separate short audio comparison found:

- Both outputs: 202,200 finite samples, 24 kHz, 8.425 seconds.
- Waveform correlation: 0.998618; normalized waveform RMSE: 5.26%.
- Maximum pointwise waveform difference: 0.1294; peak changed 0.6102 to 0.6396.
- Overall RMS changed about 0.0068%; magnitude spectral relative L2 difference
  was 2.54% (1024-sample Hann window, 256-sample hop, saved 16-bit WAVs).
- Repeated original output was identical, so the change is attributable to the
  experiment rather than normal baseline variability in this test.

Parallel reduction changes floating-point summation order. Small cell errors do
not guarantee identical final audio. These metrics are encouraging but are not
a listening assessment or a perceptual-quality acceptance test. Review the local
clips: [original](bench-results/lstm-original.wav) and
[parallel](bench-results/lstm-parallel.wav). WAV files and full raw reports are
in ignored `bench-results/`; numerical evidence is retained under `tests/`.

Implementation: `scripts/bench/lstm-kernel.mjs` and `lstm.worker.mjs`. The benchmark
compiles original and alternate shaders and switches between their pipelines
through isolated worker WebGPU hooks. It checks the complete emitted shader
against `tests/fixtures/lstm-original.wgsl` before replacing anything. The fixture
is generated by the installed ONNX Runtime 1.30.0 native WebGPU provider; upstream
[MIT-licensed implementation](https://github.com/microsoft/onnxruntime/blob/main/onnxruntime/core/providers/webgpu/rnn/lstm.cc).
No minified vendor bundle, production source, or original Pandrator file changed.

A production version should implement this in maintained runtime source, with
additional recurrent/audio correctness coverage and browser checks; the prototype
hooks are an experiment, not the proposed permanent integration.

Reproduction: build the optional worker with `node scripts/build-gpu-benchmark.mjs`,
then run Windows PowerShell:

```powershell
.\scripts\run-firefox-gpu-benchmark.ps1 -NodeExe <Windows-node.exe> -Lstm -OutputName gpu-lstm-parallel.json
.\scripts\run-firefox-gpu-benchmark.ps1 -NodeExe <Windows-node.exe> -LstmAudio -OutputName gpu-lstm-audio.json
```

The first runs four tiny cell checks, two synthesis warmups and four timed calls.
The audio mode uses the same cell checks followed by three synthesis calls and
writes two short WAVs. Both modes retain the 90-second request and two-minute
outer limits. Focused ESLint and the optional benchmark build passed.

## LSTM follow-up validation and browser comparison (2026-09-28 local time)

[Retained results](tests/gpu-lstm-followup-20260928.json). Each new text/voice case
used an original and optimized warmup, followed by one timed call of each.
These are short screening comparisons, not confidence intervals or long-book
validation. Background GPU activity was allowed throughout.

| Case            | Tokens / voice  | Original | Optimized | Less time | Waveform correlation |
| --------------- | --------------- | -------- | --------- | --------- | -------------------- |
| Greeting        | 27 / af_heart   | 877 ms   | 746 ms    | 14.9%     | 0.998939             |
| Quoted sentence | 76 / am_michael | 1,581 ms | 1,072 ms  | 32.2%     | 0.998437             |
| Paragraph       | 263 / af_heart  | 4,470 ms | 1,937 ms  | 56.7%     | 0.999303             |

All outputs were finite, had plausible amplitude, and retained exactly the same
sample count within each pair (2.0, 5.2, and 15.25 seconds of audio). All passed
the declared 0.99 correlation drift screen; this does not establish perceptual
quality. The user separately accepted the earlier 138-token listening sample.
The four independent cell-reference checks also passed again. A duplicated-object
serialization issue produced null entries in nested raw case run lists; the
retained summary reconstructs those from the complete top-level run records.
The harness now copies the nested records to avoid that serialization issue.

The optimized 138-token profile moved the hotspot away from LSTM:

| Profile                     | Warm wall time | GPU compute-pass time | LSTM-containing passes | Conv2dMM + Transpose passes |
| --------------------------- | -------------- | --------------------- | ---------------------- | --------------------------- |
| Firefox 156, 4 WASM threads | 1,300–1,374 ms | 496–511 ms            | 22.8–23.1 ms           | 315–323 ms                  |
| Firefox 156, 1 WASM thread  | 1,324–1,387 ms | 501–505 ms            | 23.1 ms                | See retained report         |
| Edge 154, 4 WASM threads    | 571–572 ms     | 276–279 ms            | 24.4–24.6 ms           | 129–137 ms                  |

One WASM thread did not improve Firefox, so the existing default remains. This
experiment changed the threading of already-CPU-assigned operations while
continuing to use WebGPU for the model; it was not a CPU backend retry.

Edge initially refused the replacement because its emitted shader adds
`enable subgroups` and two unused subgroup built-in arguments. Inspection found
no arithmetic difference. The guard now accepts exactly the captured Firefox
source or that observed Chromium variant, retains the original declarations in
the replacement, and still rejects arithmetic changes. Edge passed the four
independent numerical cell checks and three short synthesis calls, with finite
202,200-sample output. This is not an Edge original-versus-optimized waveform
comparison or a broad Chromium compatibility claim.

Firefox's five readback waits totaled 1,009–1,085 ms, versus 317–319 ms in Edge.
Some small waits were near 100 ms in Firefox and about 3 ms in Edge. These waits
include preceding GPU work and browser scheduling, not just copying data.
Convolution time also differed substantially. The evidence identifies Firefox
convolution execution and synchronization as the next investigation targets;
it does not isolate a particular driver/browser bug or imply that switching
browsers fixes the Firefox implementation. No runtime or browser setting was
changed in the production app.

Additional opt-in commands after building the benchmark assets:

```powershell
.\scripts\run-firefox-gpu-benchmark.ps1 -NodeExe <Windows-node.exe> -LstmValidation -OutputName gpu-lstm-validation.json
.\scripts\run-firefox-gpu-benchmark.ps1 -NodeExe <Windows-node.exe> -OptimizedProfile -OutputName gpu-profile-optimized.json
.\scripts\run-firefox-gpu-benchmark.ps1 -NodeExe <Windows-node.exe> -OptimizedProfile -WasmThreads 1 -OutputName gpu-profile-optimized-thread1.json
.\scripts\run-firefox-gpu-benchmark.ps1 -NodeExe <Windows-node.exe> -OptimizedProfile -Edge -OutputName gpu-profile-optimized-edge.json
```

`prepare-lstm-cases.mjs` regenerates the local tokenizer fixtures without model
inference. `lstm-validation.mjs` shares the tiny cell-reference checks between
runners. Focused ESLint, benchmark build, and exact-source guard checks passed.
The validated optimization is still confined to the experimental worker; a
maintained runtime-source integration remains to be done.

## Readback and convolution experiments (2026-09-28 local time)

Both follow-ups produced improvements that can be maintained in this repo.
[Retained measurements](tests/gpu-readback-convolution-20260928.json).
No production behavior or minified vendor bundle was changed.

### Direct WebGPU readback probe

A model-free worker copies 32 bytes or 808,800 bytes, maps the destination, and
verifies every returned word. It tests each mode twice per size in reversed
order (16 tiny copies per browser). Results include command submission and any
requested fence. This isolates the behavior from ONNX Runtime entirely.

| Mode                                                   | Firefox 156 mean | Edge 154 mean |
| ------------------------------------------------------ | ---------------- | ------------- |
| Direct map after copy                                  | 100.04 ms        | 4.39 ms       |
| Wait for queue completion before map                   | 200.82 ms        | 3.42 ms       |
| Map and queue-completion wait concurrently             | 95.24 ms         | 3.27 ms       |
| Empty queue submission every 4 ms while map is pending | 4.88 ms          | 3.14 ms       |

The pattern is consistent with delayed browser/backend progress notification;
we have not pinpointed the Firefox internal cause. Waiting for the whole queue
is not a fix. The empty-submission workaround is ordinary worker JavaScript and
does not require an upstream browser change. It is scoped to pending readbacks,
cleared on success/failure, and capped. No busy spin or permanent idle timer is
used. Power consumption and other hardware/browser versions were not measured.

### Alternating synthesis comparisons

Each test used one warmup and four timed calls in control/candidate/candidate/
control order within the same model session. The input was the established
138-token, 8.425-second af_heart fixture; FP32 weights and LSTM optimization were
unchanged. Game/background GPU contention was permitted. Use these paired
comparisons rather than subtracting earlier runs from different sessions.

| Experiment                                                     | Control mean | Candidate mean | Less generation time |
| -------------------------------------------------------------- | ------------ | -------------- | -------------------- |
| Readback workaround, optimized LSTM                            | 1,089.90 ms  | 798.29 ms      | 26.76%               |
| Convolution loop rewrite, optimized LSTM + readback workaround | 804.75 ms    | 742.68 ms      | 7.71%                |

All output SHA-256 hashes matched exactly within and across these two tests:
`f6803b430e2ac77557316709dc535003c17967449da7927aba79d65999907bfb`.
The convolution comparison also measured waveform correlation 1.0 and zero
pointwise error. Hashing and output analysis were outside measured inference.
This establishes exact agreement for the tested passage, not every input.

The five captured Conv2dMM shader variants had identical arithmetic in Firefox
and Edge; Edge added only unused subgroup declarations. For the hottest vector
variant, the experiment explicitly expands the loop over four independent
output accumulators, retaining the original dot-product accumulation order,
layout, workgroup size, and dispatch dimensions. Targeted passes fell from
177.1–177.5 ms to 106.6 ms. This is evidence that source expression affects
performance here, not proof of a particular compiler/register-allocation bug.
Other convolution variants were left unchanged.

`conv-kernel.mjs` accepts only the exact captured vector shader and compiles an
alternate pipeline in the isolated worker. The readback experiment is in
`profile.worker.mjs`; the model-free control is `readback.worker.mjs`. These are
prototypes. The browser workaround can live in this app; the convolution change
can be a small pinned runtime-source patch. Upstream acceptance is not required,
but production integration and broader short correctness checks remain separate
work. The live app still uses the original runtime path.

Reproduce after `node scripts/build-gpu-benchmark.mjs`:

```powershell
.\scripts\run-firefox-gpu-benchmark.ps1 -NodeExe <Windows-node.exe> -Readback -OutputName readback-firefox.json
.\scripts\run-firefox-gpu-benchmark.ps1 -NodeExe <Windows-node.exe> -Readback -Edge -OutputName readback-edge.json
.\scripts\run-firefox-gpu-benchmark.ps1 -NodeExe <Windows-node.exe> -OptimizedProfile -ComparePump -CaptureShaders -OutputName gpu-pump-abba.json
.\scripts\run-firefox-gpu-benchmark.ps1 -NodeExe <Windows-node.exe> -OptimizedProfile -CompareConv -PumpReadbacks -CaptureShaders -OutputName gpu-conv-unroll-abba.json
```

The optional build only writes benchmark assets. Existing 90-second request and
two-minute outer limits remain. Focused lint/build and source-transform checks
were used; no full-book, soak, or broad test suite was run.

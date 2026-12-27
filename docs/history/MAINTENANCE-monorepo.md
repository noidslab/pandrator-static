# Static application maintenance

Engineering verification on `static-audiobook-iteration5`, 2026-09-26, based on
`5e68ecc3`. Changes are in the working tree; this is not a deployment or a claim
that all original release gates pass.

Firefox follow-up: [FIREFOX-VERIFICATION.md](FIREFOX-VERIFICATION.md) records
the subsequent GPU corruption fix and ORT 1.30.0 qualification. The matrix
below records the preceding maintenance run.

## Architecture to preserve

Browser orchestration, storage, UI, speech and asset delivery belong under
`web-browser/`. Shared Python algorithms stay in Pandrator, with canonical
imports and unchanged source bytes in one deterministic archive. The native
application does not depend on the browser build or JavaScript packages.

Two native integration points changed: public `source_cleaning` exports load
lazily, with static typing declarations, and `audiobook_chunk_budget` accepts
optional explicit model metadata. Native callers retain their default catalog
lookup. The browser supplies metadata for its fixed model. Do not restore
browser-specific module loaders or swallow native import failures.

CPython/Pyodide parity checks exercise the packaged archive. Native regressions
include golden preprocessing cases captured before the static-site branch.
Changes to shared algorithms must pass both lanes.

## Efficiency and integration rules

- A speech worker serializes inference and reuses successful model setup,
  verified assets and backend selection. Warm synthesis must make zero model
  requests and report zero initialization time. Cancellation terminates the
  worker and settles queued requests; stale responses cannot affect retries.
- Kokoro integration uses public APIs in `src/lib/tts/local-kokoro.ts`, exact
  Kokoro/Transformers versions and matching staged ONNX runtime assets. There
  is no minified bundle rewriting or global fetch interception. Token overflow
  fails before inference instead of truncating narration.
- Model/Python/Pyodide cache versions derive independently from their manifests
  and are scoped by deployment path. Updating Python retains unchanged model
  downloads. New service workers wait for active clients to close.
- Packaging and fixtures are deterministic. Normal builds never rewrite tracked
  fixtures. Model staging checks immutable upstream digests. Cache adoption
  deduplicates overlapping work and retries failures.
- Keep CI scoped to the browser and shared text boundary. Avoid moving browser
  conveniences into native services or maintaining duplicate algorithms.

## Mainline development

The browser maintains its compatibility with Pandrator's existing functions.
There is no new stable API, versioning process, or response schema for mainline
contributors to maintain. If shared internals change, update the browser adapter
and its small regression fixtures in the same change. Existing adapter metadata
is an internal browser implementation detail, not a mainline compatibility promise.

Keep source-to-browser conversion in `pandrator/browser_core/` and packaging,
model defaults, runtime assets, and JavaScript integration under `web-browser/`.
The adapter retains its canonical Python import path to avoid a broad move;
desktop code should not depend on it. Do not add browser flags to native services.
The two shared changes described above are general dependency-isolation changes,
not a requirement for desktop developers to support browser machinery.

CI is separated by the affected area:

- `static-python.yml`: native regressions and existing import-isolation checks,
  plus CPython/Pyodide comparisons of the packaged Python. No model staging,
  inference, or browser build. The native job has no Node dependency.
- `static-browser.yml`: browser types, style, unit and integration checks. Stages
  Python assets only; no model downloads or synthesis. Documentation and recorded
  hardware evidence alone do not trigger this workflow.
- `static-runtime.yml`: model integrity, production browser workflows, and short
  real synthesis for changes to speech, audio export, storage, assets, and their
  integration. Also available through manual dispatch. Full-book and soak runs
  remain explicit opt-in commands and are not part of these workflows.

A shared-Python-only change therefore runs Python compatibility checks without
running the browser/runtime workflows. A browser UI-only change runs browser
checks; changes to the generation/listen/export controls also qualify runtime
integration. Workflow files list the affected paths explicitly; update those lists
when adding a new runtime entry point. Filtered workflows should not be configured
as universally required branch checks: unrelated changes do not start them.

For review, separate shared-Python dependency isolation and native regressions
from browser implementation changes and CI tooling. Preserve native entry points;
keep browser dependency updates out of the native dependency manifest. No source
moves or independent shared-package release process are needed.

Small local checks from `web-browser/` after `npm ci`:

```sh
npm run pack-python
node scripts/stage-runtime-assets.mjs
npm run test:unit:fast
npm run test:wasm
```

The two unit files requiring staged Kokoro assets run with
`npm run test:unit:assets` in runtime qualification. `npm run test:unit` still runs
all unit tests when those assets are available. Do not replace missing-model
failures with skipped tests.

## Reproduce checks

Use Node 24 and Python 3.11+. From the repository root, using a Python virtual
environment:

```sh
python -m pip install -e . 'pytest>=8.3,<9' -r web-browser/tests/requirements.txt
python scripts/test_lanes.py check
python -m pytest -q tests/test_static_native_compatibility.py tests/test_static_core_imports.py tests/test_browser_text_pipeline.py tests/test_text_preprocessor.py tests/test_audiobook_chunking.py tests/test_source_cleaning.py tests/test_test_lanes.py
cd web-browser
npm ci
npm run build
node scripts/pack-python.mjs --check
node scripts/stage-runtime-assets.mjs --check
node scripts/stage-tts-assets.mjs --check
node tests/fixtures/build-fixtures.mjs --verify
npm run check
npm run lint
npm test
npx playwright install --with-deps chromium
npm run test:e2e
TTS_EXPECT_BACKEND=wasm npm run test:tts-real
```

Set `PYTHON` if the desired interpreter is not `python3` on PATH. Never rebuild
`dist/` during browser tests. Actual WebGPU qualification needs a hardware
browser; follow [WEBGPU-VERIFICATION.md](WEBGPU-VERIFICATION.md).
The three CI workflows above separate native, browser, and runtime checks;
hosted execution of the split workflows has not yet been observed.

## Current results

| Check                                                | Result                                         |
| ---------------------------------------------------- | ---------------------------------------------- |
| Production Chromium workflows                        | 30 passed (7.9 minutes)                        |
| Focused native regression suite                      | 178 passed                                     |
| Browser unit suite                                   | 127 passed                                     |
| Packaged CPython/Pyodide parity                      | 20 passed                                      |
| Browser integration suite                            | 89 passed; one opt-in long export soak skipped |
| Fresh dependency install and production build        | Passed                                         |
| Svelte types; ESLint/Prettier                        | Passed                                         |
| Archive, runtime, pinned model and fixture integrity | Passed                                         |
| Targeted Python Ruff and basedpyright                | Passed; zero type errors/warnings              |

Final hardware qualification passed on Windows Edge 154 / RTX 3070: 2,088
compute dispatches, 650 submissions, no GPU errors or device loss. Forced WASM
and failed-GPU-session recovery also passed. Exact metrics and source/build
hashes are in [hardware evidence](tests/static-maintenance-hardware-20260926.json).
The earlier adapter qualification remains as a historical artifact.

Real CPU synthesis passed cold and warm checks with service workers blocked:
26.225 seconds of audio each. Cold setup took 1,913 ms with 19 model requests;
warm setup took 0 ms with zero model requests. Inference took 33,939 / 32,551 ms
on this host. These observations establish setup reuse, not a throughput promise.

## Remaining limits and follow-up

Human listening and audible-join gates G04/G12 remain open in the original
[release report](docs/history/browser-audiobook-delivery-report.md). This
maintenance pass does not rerun the long soak/full-book qualification or claim
Firefox/Safari coverage. Native tests emitted the existing audioop deprecation
and missing-ffmpeg warnings; they qualify text behavior, not native synthesis.

`npm audit` still reports five advisory entries: two moderate entries for the
Vitest/mock-server chain, and three high entries for the Transformers/Kokoro/
Sharp chain. Updating Vitest to 3.2.7 removed the critical advisory. Plan a
separately qualified Vitest major upgrade and track the upstream Sharp update
rather than force an unsupported dependency override. Sharp is a Node
image-processing dependency; browser speech uses the browser runtime. Keep
development/test servers local. See the
[Vitest advisory](https://github.com/advisories/GHSA-82fw-gwwq-j7x9) and
[Sharp advisory](https://github.com/advisories/GHSA-rgj7-g3m4-5g8c).

Next work should be evidence-driven: qualify supported dependency upgrades,
add browser/device coverage where needed, and finish listening and long-book
checks before claiming a complete release. Preserve the small shared-Python
boundary rather than undertaking another broad architectural rewrite.

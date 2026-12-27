# Browser audiobook (static Pandrator) ŌĆö progress record

Execution guide: `static-pandrator.md` (repository root). This file is the
resumable record required by section 2 of that guide.

## M00 ŌĆö Baseline

Milestone: M00
Status: in progress
Files changed: (none yet)

Environment recorded 2026-09-25 UTC (container: Linux x86_64):

| Item                       | Value                                                                                                                                                 |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Commit                     | `b7d23ae38853edb3ed328a63e9f533ae479d8e68` ("Build generation editing and historical settings controls") ŌĆö matches the guide's assessed revision    |
| Local changes before start | only untracked `static-pandrator.md`                                                                                                                  |
| Node                       | v24.21.0                                                                                                                                              |
| npm                        | 11.19.0                                                                                                                                               |
| Python (native)            | 3.13.15 (repo requires >=3.11,<3.13 for its own runtime; parity tests run the isolated stdlib-only package, verified against 3.13)                    |
| Browsers present           | `/usr/bin/chromium` (Playwright cache: chromium-1243, chromium_headless_shell-1243)                                                                   |
| WebGPU hardware            | **blocked/unverified in this container** ŌĆö no discrete GPU; hardware gates G05/G14 need a real desktop (guide: record as open)                      |
| ffprobe/ffmpeg             | not installed in this container; M08.13 dev-time decode verification will use a JS decoder (Mediabunny decode) instead ŌĆö recorded as plan deviation |
| npm registry               | reachable (npm ping OK)                                                                                                                               |
| Existing `web-browser/`    | none ŌĆö clean slate (M00.3)                                                                                                                          |

V1 scope (from guide section 1): static HTTPS site; EPUB/UTF-8 TXT/pasted
text import; review + chapter boundaries; English preset Kokoro voices;
local generation; pause/close/reopen resume; per-segment listen and
regenerate with take retention; full MP3 + chapter WAV/MP3 export; offline
reuse of downloaded capabilities. Closing the tab stops execution; resume =
restart from saved completed segments.

Fixed architecture: sibling app at `web-browser/` (Svelte 5 + Vite + TS),
Pyodide text worker, Kokoro inference worker, streaming export worker,
IndexedDB metadata, OPFS files, service worker for static assets only.
No Flask/API reproduction; `web/` stays untouched.

Next exact action: M00.2 read source-map files, then M01 scaffold.

### M00.2 — source-map reading (recorded 2026-09-26)

Read the entry points relevant to the four required areas and mapped each
to its browser-app counterpart. Symbol lists below are from the actual
files at commit `b7d23ae3`.

| Area              | Original source (read)                                                                                                                                                                                                             | Browser app counterpart                                                                                                                 |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Import            | `pandrator/browser_core/markup_importers.py` (`convert`, `_NarrativeHtmlParser`), `pandrator/web/source_management.py` (`preview_source_change`, `_validate_source`)                                                               | reused verbatim: `public/python/pandrator_browser_core/` + `src/lib/text/` (EPUB/TXT/PDF/HTML/MD/FB2/DOCX dispatch)                     |
| Text preparation  | `pandrator/logic/sentence_segmenter.py` (`split_text`, `predict_boundaries`), `pandrator/logic/speech_markup.py` (span/event parser), `pandrator/web/audiobook_resegmentation.py` (`project_split_markup`, `project_merge_markup`) | Pyodide worker `src/workers/text.worker.ts` + `src/lib/text/*`; split/merge parity proven by `test:wasm` (20 cases)                     |
| Audio assembly    | `pandrator/web/generation_rendering.py` (planned spans/groups, speakable filtering), `pandrator/web/soundtrack_export.py` (`ensure_soundtrack_master`, `export_soundtrack_file`)                                                   | TS reimplementation: `src/lib/jobs/engine.ts` (take pipeline) + `src/lib/audio/export.ts` (MP3/WAV/M4B/M4A), covered by integration/e2e |
| UI initialization | `web/src/routes/+layout.svelte` (`appState.initialize()` at line 130), `web/src/lib/app-state.svelte.ts` (`AppState.initialize`)                                                                                                   | `src/main.ts` → `src/App.svelte` with hash-step routing and no backend session state                                                    |

No Flask/API reproduction was needed (`web/` untouched), which is what the
fixed architecture above was chosen from this reading.

---

Milestone: M01
Status: passed
Files changed: `web-browser/` created ŌĆö package.json, package-lock.json,
tsconfig.json, vite.config.ts, index.html, src/main.ts, src/app.css,
src/App.svelte, src/lib/workflow.ts, src/lib/capabilities.ts,
src/lib/components/CapabilityReport.svelte, eslint.config.js,
.prettierrc.json, .prettierignore, .gitignore, playwright.config.ts,
scripts/serve-static.mjs, tests/e2e/shell.spec.ts.

Decisions:

- Plain Vite + Svelte 5 (no SvelteKit): single static entry URL, hash-based
  step navigation (`#import` ŌĆ” `#export`) so reload never needs a route.
- Versions pinned to `web/package-lock.json` resolutions where shared
  (svelte 5.56.4, vite 7.3.6, plugin-svelte 6.2.4, typescript 5.9.3,
  svelte-check 4.7.2, eslint 10.8.0 + @eslint/js 10.0.1, prettier 3.9.6,
  @playwright/test 1.61.1); pyodide pinned 314.0.7 (the revision that
  passed the assessment); idb 8.0.3; vitest 3.2.4.
- eslint flat config mirrors `web/eslint.config.js` (same rules).
- Playwright 1.61.1 expects chromium rev 1228; installed via
  `npx playwright install chromium` (cache already had 1243 for another
  revision ŌĆö do not reuse web/playwright.config.ts, it starts a backend).

Commands and results:

- `npm install` ŌåÆ ok (esbuild postinstall approved via `npm install-scripts
approve esbuild@0.28.2`, recorded in package.json allowScripts).
- `npm run check` ŌåÆ 0 errors, 0 warnings.
- `npm run lint` ŌåÆ eslint + prettier pass.
- `npm run build` ŌåÆ dist 42.35 kB JS / 2.85 kB CSS / 0.48 kB html, 1.04 s.
- `npx playwright test` ŌåÆ 3 passed: shell loads with static assets only
  (forbidden: /api/, manager, local model ports, pyodide, huggingface, onnx,
  jsdelivr; plus assert zero cross-origin requests), navigation survives
  reload, static server 404s /api/v1/sessions.

Real inference/browser checks performed: headless Chromium (Playwright 1228) against production `dist/` via `scripts/serve-static.mjs` (API-less).

Known limitation or blocker: `web/` regression build started in background
(recorded under M10.8 when confirmed). WebGPU hardware still blocked in
this container (M00.5).

Next exact action: M02.1 pack-python.mjs + browser_core entry glue.

---

Milestone: M02
Status: passed

Files changed (new):

- `pandrator/browser_core/__init__.py`, `pandrator/browser_core/api.py` ŌĆö
  portable glue (stdlib only; packaged verbatim into the generated
  namespace; lazy sibling/`deterministic` resolution avoids the eager
  `pandrator.logic.source_cleaning.__init__`).
- `web-browser/scripts/pack-python.mjs` ŌĆö byte-identical copy of the 8
  deterministic EPUB files -> `public/python/pandrator_browser_core/epub/`
  - glue -> package root; SHA-256 manifest; `--check` drift gate (also
    detects unexpected extra files).
- `web-browser/scripts/stage-runtime-assets.mjs` ŌĆö stages pinned pyodide
  314.0.7 runtime files (12.9 MiB) -> `public/runtime/` + manifest;
  `--check` gate.
- `web-browser/src/workers/text.worker.ts` ŌĆö lazy Pyodide boot, manifest
  hash verification, `assetRoot()` prod rule (`new URL('../',
import.meta.url)` from `<base>/assets/`), temp FS paths constructed by
  the app (`/tmp/pandrator-import-<uuid>.epub`, unlinked in finally).
- `web-browser/src/lib/text/protocol.ts`, `src/lib/text/import.ts` ŌĆö
  requestId/projectId/runToken message protocol + main-thread client.
- `web-browser/src/lib/components/steps/ImportStep.svelte` + App wiring ŌĆö
  first real import UI (file picker -> worker -> summary/preview).
- Fixtures: `tests/fixtures/build-fixtures.mjs` (deterministic zip writer,
  fixed 2020 timestamps; ordinary-chapters / spine-order / footnotes-front /
  large-book), `tests/fixtures/record-expected.mjs`,
  `tests/fixtures/expected/*.json`, `tests/fixtures/generated-hashes.json`.
- Tests: `tests/unit/packaging.test.ts` (5), `tests/wasm/parity.test.ts`
  (10), `tests/wasm/native_runner.py`, `tests/e2e/import.spec.ts` (2),
  vitest.{unit,wasm,integration}.config.ts.

Decisions:

- Expected outputs are recorded FROM the reference implementation and then
  frozen; every subsequent run (native, Pyodide, browser) must match byte
  for byte. `record-expected.mjs` is re-run only on deliberate behavior
  changes, with the diff reviewed.
- Fixtures are built (not hand-zipped) but `generated-hashes.json` +
  `--verify` guarantee byte-stability; committed as evidence.
- The test suite duplicates worker staging logic intentionally (independent
  re-staging of the generated package catches drift between worker and
  reference harness).
- `checkJs` relaxed to false in tsconfig: build-script .mjs files rely on
  runtime `--check` gates + unit tests instead of static typing; .ts/.svelte
  remain strictly checked.
- Pyodide under Vitest needs an explicit `indexURL` (Vitest rewrites
  `import.meta.url`, default resolves to a nonexistent `src/js` path).

Commands and results (M02 gate):

- `npm run check` -> 0 errors, 0 warnings.
- `npm run lint` -> pass.
- `npm run assets:prepare` -> pack-python 10 files, runtime staged,
  4 EPUB fixtures (large-book text = 44,712 chars, 8 chapters; >20k for
  M05.12).
- `npm run test:unit` -> 5 passed (incl. tamper detection: modifying a
  generated file makes `pack-python --check` fail, then restores).
- `npm run test:wasm` -> 10 passed: native == expected and Pyodide ==
  expected exactly for all 4 fixtures; isolation asserts no
  flask/sqlalchemy/litellm/requests/pandrator modules in either runtime;
  broken input -> structured `{ok:false, errorType:BadZipFile}` (native
  assertion corrected from ValueError).
- `npm run build` -> 1.2 s; dist contains runtime/ + python/ manifests.
- `npx playwright test` -> 5 passed: import e2e drives the REAL Pyodide
  worker in headless Chromium (44,712 chars / 8 chapters), >10 animation
  frames rendered while busy (M02.10 responsiveness), zero cross-origin
  requests during extraction; shell tests unchanged.
- Native checks: `ruff check` + `ruff format --check` +
  `basedpyright pandrator/browser_core/` -> all clean (ruff reformatted one
  line in api.py; re-ran pack + full chain afterwards).

Real inference/browser checks performed: Pyodide 314.0.7 (Node) and
Chromium 1228 (Playwright) executed the packaged extraction end-to-end.

Known limitation or blocker: WebGPU hardware still blocked in this
container (M00.5); TTS not yet reachable from the UI.

Next exact action: M03.1 inventory Kokoro ONNX export assets.

Milestone: M03 (M03.1-M03.3, M03.6-M03.8 done; M03.4/M03.5 WebGPU half and
M03.9 listening remain open for lack of GPU hardware / human ear ŌĆö allowed by
the milestone gate wording)

Status: DONE (gate satisfied via the WASM path; WebGPU path evidence open).

Changes:

- `src/workers/tts.worker.ts` ŌĆö lazy `import('kokoro-js')` inside the worker,
  pinned `onnx-community/Kokoro-82M-v1.0-ONNX` revision staged by
  `scripts/stage-tts-assets.mjs` (q8 + fp32), `env.wasmPaths` pointing ONNX
  Runtime at same-origin `models/kokoro/ort/`, custom fetch resolver for
  `models/...` (incl. kokoro's absolute-path rewrite of model URLs) against
  the deployment base, PCM validation (finite, peak<=1, nonzero), device
  probe, WebGPU->WASM dispose-and-fallback with measured-timing note.
- `src/lib/tts/tts.ts` ŌĆö main-thread client; lazy worker creation; one
  worker restart + forced-WASM retry when the worker reports
  `engine-state-corrupted`.
- `vite.config.ts` ŌĆö kokoro adapter plugin (also in `worker.plugins`: Vite 7
  runs only `worker.plugins` inside worker bundles) pins the model revision,
  forces `allowRemoteModels:false`, rewrites `resolve()`/`main` voices paths
  to the staged directory; `server.headers` COOP/COEP/CORP for dev.
- `playwright.config.ts` + `preview:static` ŌĆö serve with
  `--cross-origin-isolated` (SharedArrayBuffer -> threaded ORT WASM on
  > =4-core machines; this 2-core box stays at the library default of
  > `min(4, ceil(cores/2)) = 1` thread).
- `tests/e2e/tts.spec.ts` ŌĆö download assertion now clicks the explicit
  `tts-download` link (the app renders a `<a download>`; it never auto-
  downloads) instead of waiting for a spontaneous download event.

Root cause fixed during M03 (important for future work): kokoro-js bundles
transformers.js/ORT with a module-scope memo in the session-create wrapper
(`let R; ... R ??= first create`, never cleared). A failed WebGPU
`from_pretrained` leaves a rejected promise there, so every later WASM
session create re-throws the stale `[webgpu] Failed to get GPU adapter`
error ŌĆö in-worker fallback can never recover from it. Mitigation is two
layered: (1) probe `navigator.gpu.requestAdapter()` before ever attempting
WebGPU (headless/no-GPU environments go straight to WASM), (2) if a stale
`[webgpu]` error still surfaces from the WASM path, the worker posts
`engine-state-corrupted` and the client restarts the worker (fresh module
state) and retries once forced to WASM.

Commands and results (M03 gate):

- `npm run lint` (eslint + prettier) -> clean.
- `npx svelte-check --tsconfig ./tsconfig.json` -> 0 errors, 0 warnings.
- `npm run test:unit` -> 17/17 (wav encode/decode, kokoro adapter, etc.).
- `npm run build` (assets:prepare + vite build) -> BUILD_OK; built chunk
  `dist/assets/kokoro.web-*.js` contains the pinned-revision/offline/voices
  patches.
- `npx playwright test` -> 6/6 passed (import x2, shell x3, real TTS slice).
  Real slice: `backend wasm ┬Ę 24000 Hz ┬Ę audio 26.23 s ┬Ę engine ~5.3 s ┬Ę
synthesis ~150 s ┬Ę peak 0.586` on this 2-core container (single-threaded
  WASM; expect far faster on >=4-core machines), downloaded
  `pandrator-preview.wav` parses as mono/16-bit/24000 Hz with duration in
  range, and ZERO cross-origin requests (offline route aborts).

Known limitation or blocker:

- WebGPU initialization/synthesis evidence (M03.4, M03.5 fp32) needs real
  GPU hardware ŌĆö open, per the gate ("hardware checks unavailable in the
  current environment remain open").
- M03.9 audible-defect listening is a human step; machine checks only
  (peak/duration/sample rate). Synthesis here is ~0.17x realtime on this
  2-core VM; verify on real hardware.
- Kokoro's session-create memo (above) means a genuine post-adapter WebGPU
  session failure still costs one worker restart + full engine reload.

Next exact action: M04.1 IndexedDB project records per section 5.

---

Milestone: M04
Status: passed (storage layer + tests; UI surfaces remain as wiring tasks)

Files changed (new under `web-browser/src/lib/storage/` unless noted):

- `types.ts` ŌĆö section 5 record contracts (Project, Source, Chapter, Segment,
  Take with state machine `writing|failed|ready`, TakeSelection, Job, Export,
  KV, ModelRun).
- `files.ts` ŌĆö FileStore contract + OpfsFileStore (create/open/lock, clear
  partial) + MemoryFileStore (tests, identical observable semantics);
  `setFileStore` injection seam.
- `db.ts` ŌĆö IndexedDB schema v1, stores
  projects/sources/chapters/segments/takes/selections/jobs/exports/kv +
  modelRuns/cacheAssets with indexes, runToken pair, kv helpers, job
  progress, atomic `publishTake` (single transaction across takes +
  selections + jobs).
- `takes.ts` ŌĆö two-step write/close/validate/publish: `reserveTake` (writing
  row first), `commitTake` (bounded write -> sha256 -> read-back validation
  -> stale-run-token/signature checks -> publish; quota, stale, signature
  outcomes as structured results).
- `locks.ts` ŌĆö Web Locks wrapper (generate/backup/export/project locks),
  `isLockHeld` degrades to false when the API is absent.
- `quota.ts` ŌĆö QuotaExceededError detection, storage estimate/persist with
  "refused as normal outcome", `spaceShortfall(required, estimate)` math.
- `recovery.ts` ŌĆö `reconcileOnStartup` (lock-aware writing-row cleanup,
  export cleanup, orphan sweep, interrupted-job marking with live-tab
  recheck), `deleteProjectData` (project-scoped, models/other projects
  untouched).
- `zip.ts` ŌĆö streaming ZIP writer (CompressionStream deflate-raw + data
  descriptors, no whole-entry buffering) + central-directory reader with
  exact CRC/size validation, entry/size/total limits, path-traversal guard.
- `project-backup.ts` ŌĆö versioned container (M04.8-M04.10): manifest.json
  first with per-file SHA-256 + canonical records checksum, staged-then-
  published import (one IDB transaction as the commit point, staged file
  rollback on failure), `createBackupBlob`/`createBackupChunks`/
  `importBackup({replaceExisting})`.
- `src/lib/util/sha256.ts` ŌĆö incremental SHA-256 + bounded-slice
  `sha256Blob`.
- Tests: `tests/integration/setup.ts` (fake-indexeddb 6.2.5, exact pin),
  `helpers.ts`, `takes-commit.test.ts` (9), `recovery.test.ts` (6),
  `backup-roundtrip.test.ts` (10), `quota.test.ts` (7),
  `tests/unit/sha256.test.ts` (5); `vitest.integration.config.ts` now runs
  real tests (`passWithNoTests:false`); `npm test` aggregate script added.

Decisions:

- Recovery is lock-aware: writing rows + orphan sweep only run while the
  generation lock is free; export cleanup under the export lock ŌĆö otherwise a
  neighbour tab mid-commit would be corrupted (found while writing tests).
- Backup manifest is pre-hashed at creation (bounded reads) so import can
  validate fully BEFORE publishing anything; zip reader uses the central
  directory (Blob random access) rather than data-descriptor guessing.
- Backup zip entry order: manifest first (import requires it), files in
  declared order; `files/<opfs path>` naming with `projects/<id>/` prefix
  enforced.

Commands and results (M04 gate):

- `npm run test:integration` -> 32/32 passed (interruption boundaries:
  after reserve / after write / stale run token / signature change; failed
  regeneration cannot erase a good selection; quota cleanup; lock-aware
  recovery keeps another tab's live job; zip limits + tampered backup
  rejected before publish; full wipe + restore preserves selections and
  audio hashes).
- `npm run test:unit` -> 22/22 (sha256 FIPS vectors, chunk-independence,
  WebCrypto cross-check added).
- `npx svelte-check` -> 0 errors; eslint + prettier clean on all files
  above.

Known limitation or blocker: WebGPU hardware open (M00.5).

M04 UI wiring completed in the same pass:

- `src/lib/components/ProjectsPanel.svelte` ŌĆö project list with source
  filename, segment/ready-take counts, timestamps; Open (restores active
  project, routes to review when segments exist), Export backup (downloads
  `<title>.pandrator-backup.zip` via explicit `<a download>`), Import
  backup (file input -> importBackup, validation errors shown inline),
  Delete (confirm -> deleteProjectData, active-project kv cleared).
  Storage footer: usage/quota bytes, observed persistence state, explicit
  "Ask browser to keep this data" button calling requestPersistence (never
  auto-prompts; refusal surfaces backup guidance).
- `src/App.svelte` ŌĆö startup reconcileOnStartup() with recovery notice
  banner, active project restore from `settings:activeProject` kv, panel
  rendered above ImportStep on the import step.
- `quota.ts` ŌĆö estimateStorage now only observes persisted(); prompts moved
  to user-initiated requestPersistence() (spec: persistence request must be
  user-initiated; refused = normal outcome).

Verification after wiring: svelte-check 0 errors; eslint+prettier clean;
`npm run test` -> 22 + 10 + 32 passed; `npm run test:e2e` -> 6/6 passed
(App.svelte changed, full e2e rerun).

Next exact action: M06 resumable generation core (jobs/run-token engine +
generation client), coordinate with M05 review/segmentation handoff.

---

Milestone: M05 (import and review pipeline for books)
Status: passed (M05.1ŌĆōM05.13 all landed and gated; WebGPU-specific hardware
evidence stays under M00.5/M10.6)
Files changed: `pandrator/logic/source_cleaning/deterministic/text_segments.py`
(new, stdlib-only segmentation), `pandrator/browser_core/` (api.py
extract_text/segment_text + epub/text_segments modules), repacked
`web-browser/public/python/pandrator_browser_core`, `tests/test_browser_text_pipeline.py`,
`scripts/test_lanes.py`, `web-browser/src/lib/text/protocol.ts`,
`web-browser/src/workers/text.worker.ts`, `web-browser/src/lib/text/import.ts`,
`web-browser/src/lib/text/review.ts`, `web-browser/src/lib/components/steps/ImportStep.svelte`,
`web-browser/src/lib/components/steps/ReviewStep.svelte`, `web-browser/src/App.svelte`,
`web-browser/scripts/run-tts-real.mjs`, `web-browser/scripts/run-soak.mjs`,
`web-browser/scripts/tts-harness.mjs`, tests (unit/integration/e2e).

Key decisions:

- All extraction/segmentation logic stays in Python (browser_core packs it
  into the Pyodide worker); workers are sequential and creation remains
  lazy ŌĆö no executor/storage imports in the text path (M05.7).
- Budgets are enforced in two layers: main-thread pre-checks
  (IMPORT_LIMITS) reject before a worker spins up; Python re-checks and
  raises structured LimitExceeded codes (`txt_too_large`, `epub_too_large`,
  `epub_too_many_entries`, `epub_zip_expanded_too_large`) that map to the
  ImportRejectedError message shown in the UI (M05.2).
- Import adopts a project WITHOUT auto-navigating; an explicit
  "Continue to Review" link moves on so the import summary (and its e2e
  contract) stays readable.
- Resegmentation id policy (M05.11): unchanged text keeps id + revision
  (takes keep their signature match); leftover new entries pair
  positionally with leftover old segments so ids survive wherever a slot
  exists; only survivors' textRevision bumps, which is exactly what makes
  stale takes show as stale instead of vanishing.
- Pronunciation rules apply in list order, find is literal (regex
  metacharacters escaped), matching is case-insensitive unless flagged,
  and replacement text is always literal ('$'-patterns escaped).
- The exportable "review text" remains a derived cache ŌĆö review edits
  update segment records in place; source bytes in OPFS are never mutated.

Commands and results (M05 gate):

- `python scripts/test_lanes.py check` -> exit 0 (also registered three
  pre-existing web tests that had never been assigned to a lane ŌĆö
  `test_generation_display_subtitles/queue_visibility/settings_source`,
  all 27 pass locally).
- `python -m pytest tests/test_browser_text_pipeline.py tests/test_audiobook_chunking.py -q`
  -> 36 passed (native: budgets, UTF-8, safe-boundary Ōēż240 splits,
  abbreviation/dialogue/initial/Unicode-apostrophe cases, >20k chars,
  unpackable-zip and non-zip EPUB).
- `npm run check` (svelte-check) -> 0 errors, 0 warnings; `npm run lint`
  (eslint + prettier) -> clean.
- `npm run test` -> unit 46 passed (incl. pronunciation semantics +
  Kokoro token-budget evidence), wasm 20 passed (nativeŌåöPython parity for
  extract/segment incl. segment-parity suite), integration 62 passed,
  1 skipped (env-gated export soak).
- `npm run test:e2e` -> 8/8 passed in a real browser: EPUB import in the
  worker with responsive UI, large-book import (44,712 chars ŌåÆ segmented),
  TXT import ŌåÆ immutable source ŌåÆ Review with 2 chapters ŌåÆ segment edit ŌåÆ
  "revision 2" persisted, paste import, shell/static/no-backend assertions,
  and the real offline-TTS slice.
- `npm run test:tts-real` -> PASS: backend=wasm, 26.225 s decoded audio,
  peak 0.586 (silent/mock output cannot pass the decoder assertions).
- `SOAK_MINUTES=0.5 SOAK_SKIP_EXPORT=1 npm run test:soak` -> PASS;
  measurements written to `review-notes/soak/tts-soak-*.json`. The default
  run is a 60-minute inference soak plus the M08.15 export soak.

Known limitation or blocker: review rename/split/resegment/pronunciation UI
flows are covered by unit + integration tests but only TXT import + segment
edit have dedicated e2e; budget-rejection UI shows structured codes (tested
natively and in integration) without a dedicated e2e; M05.8's live
token-budget re-check rides on `test:tts-real` (per the staged-tokenizer
evidence test); WebGPU hardware gates (M00.5/M10.6) remain open ŌĆö this
container has no GPU.

Next exact action: M09 dynamic loading/caching/offline, then M10
qualification gates (M10.2 60-minute soak and M10.6 need the recorded
desktop device).

Milestone: M06
Status: passed (engine + UI + tests; end-to-end book generation waits on
M05 segments in the UI ŌĆö integration tests already exercise the full path)

Files changed (new under `web-browser/` unless noted):

- `src/lib/jobs/manifest.ts` ŌĆö model identity from `models/kokoro/MANIFEST.json`
  (session-cached, literal-pin fallback for tests), `segmentSignature`
  (canonical-json SHA-256 over speechText + text/pronunciation revisions +
  voice/speed/quality/style + model identity; device/runtime deliberately
  excluded ŌĆö ort patch bumps must not mass-invalidate takes; runtime recorded
  on takes as fact), `buildManifest` (ordered active-revision segment ids).
- `src/lib/jobs/engine.ts` ŌĆö `runGeneration`: fail-fast exclusive
  GENERATION_LOCK (already-running outcome), fresh run token before any
  synthesis, durable-progress recompute persisted token-guarded after every
  commit, per-segment failure tolerance, abort between segments with
  `abortState: 'paused'|'canceled'`, hard-stop (shared TTS dispose) when an
  abort interrupts in-flight synthesis, superseded-run early exit with zero
  further writes, injectable `synthesize`/`store`/`model`/`makeTakeId` seams,
  shared warm TtsEngine instance across runs (M06.8).
- `src/lib/jobs/run-state.ts` ŌĆö module-scope live run snapshot + listener
  registry + abort scope; survives step navigation so Pause stays reachable
  and progress keeps feeding; page reload falls back to durable job rows.
- `src/lib/storage/locks.ts` ŌĆö `tryExclusiveLock` (ifAvailable semantics;
  own LockManagerLike extended), Node 24 provides real navigator.locks so
  integration tests exercise actual lock contention.
- `src/lib/tts/tts.ts` ŌĆö injectable worker factory (`TtsWorkerLike`),
  listener registration centralized in ensureWorker (fixes latent gap:
  factory-created workers previously got no message listener).
- `src/lib/components/steps/GenerateStep.svelte` ŌĆö voice select from staged
  MANIFEST voices (16 English), speed, quality; Start/Resume/Pause; live
  progress bar + ETA + failed list; durable job row summary; settings
  persisted to `settings:generation:<projectId>` kv.
- Tests: `tests/unit/tts-client.test.ts` (5: stale-run-token drop, progress
  routing, corrupted-engine worker restart + forced-wasm repost, dispose),
  `tests/integration/generation.test.ts` (8: full publish+auto-select+durable
  monotonic progress, resume skips durable takes (0 synth calls), pause keeps
  completed and resumes, per-segment failure tolerance, mid-synthesis text
  edit refuses publish (no row, no file), token rotation => superseded with
  zero writes and newer owner untouched, lock contention => already-running,
  empty manifest no-op).

Decisions:

- Device excluded from signature (wasm/webgpu must be interchangeable for
  the same intended audio); backend/precision still recorded per take.
- Job progress is recomputed from storage (signature-matching ready takes)
  instead of incrementally accumulated ŌĆö resume across runs cannot
  double-count and a crash between commit and progress write self-heals.
- Node 24 has navigator.locks: the M06.3 test holds the real lock and
  asserts the fail-fast outcome ŌĆö no lock polyfill, no mocks.

Commands and results (M06 gate):

- `npx svelte-check` -> 0 errors, 0 warnings; eslint + prettier clean.
- `npm run test` -> 27 unit + 10 wasm + 40 integration, all passed.
- `npm run build` -> ok (104.92 kB main, 13.9 s).
- `npm run test:e2e` -> 6/6 passed (App/GenerateStep changed; real TTS slice
  unchanged and green).

Known limitation or blocker: UI-level generation e2e needs M05's review
step to create segments (the engine path itself is integration-tested);
WebGPU hardware open (M00.5).

Next exact action: M07 listen step (per-segment playback, regenerate with
take retention, selections) or M05 handoff when review/segmentation lands ŌĆö
whichever unblocks first.

---

Milestone: M07
Status: passed (listen/regenerate/selection core; end-to-end listening on
real books still waits on M05 segments in the UI ŌĆö storage paths fully
integration-tested)

Files changed (new under `web-browser/` unless noted):

- `src/lib/storage/selections.ts` ŌĆö `selectTake` (switch always clears any
  prior mismatch acknowledgement), `acknowledgeTakeMismatch` (M07.5 explicit
  keep), `isTakeStale(take, desiredSignature)` ŌĆö staleness is purely
  signature-based (text/pronunciation/voice/speed/quality/model).
- `src/lib/audio/playback.ts` ŌĆö `TakePlayer`: one audible take at a time,
  object-URL revoke on every stop/replace, toggle-play same path, onEnded
  hook, autoplay/decode failure cleanup; `takeDurationSeconds` pure helper;
  `sharedTakePlayer` session singleton.
- `src/lib/jobs/engine.ts` ŌĆö new options: `force` (synthesize even when a
  signature-matching take exists ŌĆö regenerate path) and `selectPublished`
  (successful publish moves the selection; a FAILED generation still never
  touches the existing selection). Batch runs keep their existing behavior:
  existing selection preserved, first-generation auto-select only.
- `src/lib/components/steps/ListenStep.svelte` ŌĆö per-segment rows grouped
  with chapter labels; Play/Pause + Stop; take switcher when >1 take;
  take metadata (voice, backend/precision, duration, sample rate); stale
  warning with ŌĆ£Keep this takeŌĆØ acknowledgement; single-segment Regenerate
  (force + selectPublished, current settings); paged rendering (50 at a
  time); summary of segments with takes.
- Tests: `tests/unit/playback.test.ts` (duration helper edge inputs);
  `tests/integration/takes-lifecycle.test.ts` (4: forced regen retains old
  take + file and selects the new one, FAILED forced regen leaves selection
  untouched, selection switch clears acknowledgement + signature-based
  staleness round-trip, voice-change batch regen adds a take without
  deleting or hijacking the selection).

Decisions:

- Batch regeneration never changes an existing selection (asserted);
  only single-segment Regenerate (explicit user intent) re-selects.
- Staleness derives from the shared segmentSignature, so the Listen step
  and the generation engine always agree on what ŌĆ£matchingŌĆØ means.
- Playback is a module singleton with explicit revoke; component unmount
  stops nothing by design (shared player outlives the step), but the step
  exposes Stop playback and clears its onEnded hook on unmount.

Commands and results (M07 gate):

- `npx svelte-check` -> 0 errors, 0 warnings; eslint + prettier clean.
- `npm run test` -> 29 unit + 10 wasm + 44 integration, all passed.
- `npm run build` -> ok (112.67 kB main, 13.9 s).
- `npm run test:e2e` -> 6/6 passed (ListenStep replaced a placeholder;
  navigation e2e walks it).

Known limitation or blocker: ListenStep rows render only after M05
segments exist (component shows a hint otherwise); WebGPU hardware open
(M00.5). Playback itself not covered by automated e2e (needs generated
takes in the UI path) ŌĆö covered by manual review after M05.

Next exact action: M08 export (MP3/M4B via lamejs + selectors), or M05
handoff when review/segmentation lands.

---

Milestone: M08 (export full books with bounded memory)
Status: passed

Files changed (new under `web-browser/` unless noted):

- `src/lib/audio/timeline.ts` ŌĆö PAUSE_MS defined ONCE (0 / 300 / 1000)
  (M08.10), `planExport` validation + refusal reasons naming exact segments,
  integer-frame timeline (M08.11), chapter markers, `wavOverflowFrames`.
- `src/lib/audio/export.ts` ŌĆö `captureExport` (deep-frozen immutable
  manifest, M08.1), `runExport` (single continuous encoder session,
  sequential encodeŌåÆwrite backpressure M08.6, publish-on-close M08.12,
  abort discards partials, EXPORT_LOCK single-flight, chapter scope, WAV
  overflow refusal before opening a writer, kv records `exports:<pid>`).
- `src/lib/storage/files.ts` ŌĆö `ByteWriter` + `FileStore.openWriter`
  (explicit byte position per chunk M08.7; OPFS seek-per-write, Memory
  assembles sparse chunks on close; abort leaves no file). Test double in
  takes-commit.test.ts updated.
- `src/lib/components/steps/ExportStep.svelte` ŌĆö full Export UI replacing
  the placeholder: format/bitrate/scope, Prepare (capture ŌåÆ summary or
  exact per-segment issue list), Export with progress bar + Cancel,
  ready/failed/canceled records with Download (OPFS file ŌåÆ object URL)
  and Remove; leaving the step cancels (manifest kept for retry).
- `src/lib/components/ProjectsPanel.svelte` ŌĆö delete guard: refuses while
  an export record is running, EXPORT_LOCK is held, or GENERATION_LOCK is
  held (M08.2).
- Deps: `@breezystack/lamejs` (the `lamejs` package is ESM-broken ŌĆö
  MPEGMode ReferenceError ŌĆö and its dist only attaches to global scope).
- Tests: `tests/unit/timeline.test.ts` (8), `tests/integration/export.test.ts`
  (9), `tests/integration/export-soak.test.ts` (M08.15, gated EXPORT_SOAK=1).

Decisions:

- Independent decode (M08.13/14): ffprobe is unavailable on this aarch64
  container, so dev tests decode our MP3 with Python `soundfile`/libsndfile
  (independent of lamejs), never a runtime dependency. Codec-delay
  tolerance -0.05/+0.30 s; measured 1.056 s decoded vs 1.000 s encoded on
  a probe clip. WAV sample counts asserted EXACT against the plan.
- Mediabunny deferred to M11/M4B: MP3+WAV needs only the LAME session;
  M08.5 lazy-load satisfied ŌĆö `vite build` emits a separate lazy
  `lamejs-*.js` chunk (168.95 kB) via dynamic import.
- Pauses: a segment's single boundaryAfter value means the strongest
  boundary applies exactly once by construction; all timeline math is
  integer sample frames, ms only at display edges (M08.11).
- Export manifests are deep-frozen snapshots; later segment/selection
  edits cannot mutate them (JSON-equality assertion in tests).
- WAV headers derive from the precomputed plan totals, so RIFF size fields
  are exact and can never wrap; overflow refuses before a writer opens.
- Export records live in kv `exports:<projectId>` (no IDB schema bump);
  failed/canceled records keep the manifest for retry.

Commands and results (M08 gate):

- `npx svelte-check` -> 0 errors; eslint + prettier clean.
- `npx vitest run --config vitest.unit.config.ts` -> 37 passed (8 new).
- `npx vitest run --config vitest.integration.config.ts` -> 53 passed,
  1 skipped (soak, env-gated): export suite covers immutable manifest,
  exact WAV (7200-frame paragraph pause at exact offset, byte-exact take
  resume, exact header sizes), libsndfile-decoded MP3 within tolerance,
  chapter scope, failure publishes nothing + retry succeeds, cancel,
  oversized-WAV refusal, active-export detection.
- M08.15 soak: `EXPORT_SOAK=1 npx vitest run --config
vitest.integration.config.ts tests/integration/export-soak.test.ts` ->
  PASS in 681 s. Evidence line: `[soak] 10.05 h audio ŌåÆ 289 MB MP3 in
681 s (53.1├Ś realtime), heap +91 MB` ŌĆö 600 streamed fixture takes (PCM
  generated on demand, never stored), CBR bytes within ┬▒3% of 64 kbps,
  heap growth 91 MB vs <600 MB bound (10 h resident PCM would be ~1.7 GB).
- `npm run build` -> ok, separate lazy lamejs chunk verified.
- `npm run test:e2e` -> 6/6 passed.

Known limitation or blocker: exports single-flight per browser
(EXPORT_LOCK); navigating away from Export cancels an in-flight export
(manifest retained); MP3 frame-join listening (M08.14 aural check) not
possible offline in this container ŌĆö joins verified structurally (exact
WAV positions + decode duration); WebGPU hardware open (M00.5).

Next exact action: M09 dynamic loading/caching/offline, or M05 handoff
when review/segmentation lands.

---

Milestone: M09 (service worker / caching / offline readiness)
Status: passed (all M09.1–M09.9 landed and gated; full e2e suite green)

Files changed (under `web-browser/` unless noted):

- `public/sw.js` — versioned cache triad (`pandrator-shell-<buildstamp>`,
  `pandrator-assets-<manifest-revision>`, legacy voices cache deleted once);
  install precaches index.html + every hashed shell asset listed by
  `precache-manifest.json` (entry, CSS, workers, lazy chunks — lamejs MP3
  encoder included) so dynamic imports and `new Worker(...)` fetches resolve
  offline (M09.6); staged assets (models/python/runtime) served CACHE-FIRST
  from the versioned asset cache with network fill — the TTS worker's
  integrity verification must read exactly those bytes (M09.4);
  large-file verification HEAD requests are answered from the cache too
  (the fetch event previously dropped non-GET, which broke offline
  verification with `ERR_INTERNET_DISCONNECTED`); `assetCacheName()` probes
  the MANIFEST with `cache: 'reload'` online and falls back to the cached
  MANIFEST copy offline (memoized per SW lifetime) so status/adopt/clear
  keep addressing the populated cache with the network cut; message handlers
  for status/adopt/clear (adopt uses `force-cache` to reuse the HTTP cache).
  No `clients.claim`/`skipWaiting` (M09.7).
- `vite.config.ts` — `precacheManifest()` plugin emits
  `dist/precache-manifest.json` (all `./assets/*` files) next to the existing
  `stampServiceWorker()`.
- `src/lib/offline.ts` — status snapshot phases, `refreshOfflineStatus`,
  required-asset seeding (model floor + default voice + python/runtime
  trees), `noteModelUse`/`noteRuntimeUse` adoption, `clearModelCache`,
  `markOfflineBootValidated` (M09.8). Python adoption URLs include the
  `pandrator_browser_core/` package directory exactly as text.worker fetches
  them (12 files were previously seeded under the wrong path and never
  counted/cached).
- `src/lib/tts/tts.ts` — `cancelPending` (M09.5); after a cancel the engine
  TERMINATES and re-creates the worker: a cancel can land while
  transformers/kokoro is mid-init, where the abort poisons their
  module-level fetch promises (G17 retry-after-cancel needs a clean worker).
- `src/lib/components/OfflineStatus.svelte` — indicator (starting /
  registering / no-controller / assets-pending / awaiting-verification /
  ready + fractions), Remove-model-cache action.
- `src/lib/components/steps/GenerateStep.svelte` — `saveSettings` stores a
  plain `{...settings}` copy: Svelte 5 `$state` proxies are not
  structured-cloneable, and the raw proxy made the IndexedDB put throw
  `DataCloneError`, silently aborting Start() before `beginRun` (generation
  never started through the UI).
- `src/lib/components/steps/ExportStep.svelte` — same class of fix:
  export manifest held in `$state.raw` (deep data handed to `runExport`,
  which persists parts of it), Remove stores plain copies, and `start()`
  gained a missing catch so export failures surface as a notice.
- `tests/e2e/offline.spec.ts` — G15 (warm online → full offline cycle:
  indicator gate, offline shell reload, pasted import, preview synthesis,
  generation to `State: completed`, WAV export with byte-level parse,
  project resume), G06 (corrupt cached tokenizer_config → verification
  `drift` error → remove model cache → preview recovers), M09.5 (delayed
  model route → cancel → retry succeeds).
- Tests: `tests/unit/model-manifest.test.ts`,
  `tests/unit/lazy-engines.test.ts`, `tests/unit/tts-client.test.ts`
  (cancel → worker restart + fresh-worker retry),
  `tests/integration/offline.test.ts`, `scripts/serve-static.mjs`
  (`--base` subpath prefix, M09.9).

Decisions:

- Staged assets are cache-first, everything else network-first: offline
  semantics become unconditional (no network race), and corruption in the
  asset cache is exactly what verification sees (before, network-first
  served pristine server bytes and the corruption test could never fail).
- The asset cache name must be derivable with the network cut: the
  `cache: 'reload'` MANIFEST probe is the online path, the cached MANIFEST
  is the offline fallback; `unversioned` is the last resort.
- Shell precache list is build-emitted (hashed names) rather than
  runtime-discovered; dev without the file installs shell-only.
- Cancel semantics: worker retirement on every cancel (costs one model
  re-init on the next run; buys deterministic recovery from poisoned
  loader promises).
- `$state` proxies never touch structured clone: copies at the two kvSet
  boundaries, `$state.raw` for deep export data.

Commands and results (M09 gate):

- `npx tsc --noEmit` → 0. `npx svelte-check` → 0 errors, 0 warnings.
  `npx prettier --check .` → clean.
- `npm test` → 11 files, 77 passed + 1 skipped (unit + integration).
- `npm run build` → ok; `dist/precache-manifest.json` = 7 entries.
- `npx playwright test` → **11/11 passed (19.4 min)**: shell (3),
  import (2), navigation, tts (1), export, offline (3: G15 8.2 min,
  G06, cancel). Headless Chromium against production dist via
  `scripts/serve-static.mjs --cross-origin-isolated`.

Known limitation or blocker: WebGPU hardware gates (G05/G14) open in this
container (M00.5); `warmServiceWorker` now waits for the registration to
fully settle (no installing/waiting worker) before reloading — reloading
during an install left the navigation uncontrolled and controller
attachment hung (observed flake, fixed deterministically).

Next exact action: M10 V1 qualification (G01–G19 evidence, README, reports).

## Iteration 4 (in progress) — M10 qualification

Fresh section-8 sequence (M10.1 evidence, `/tmp/web-sequence2.log`, all
exit 0): `npm run check` → 0 errors/0 warnings; `npm run lint` → clean
(one prettier fix on `offline.ts` type import); `npm run test:unit` → 20
passed; `npm run test:wasm` → 55 passed; `npm run test:integration` → 77
passed + 1 skipped; `npm run build` → ok; `npx playwright test` → **11/11
passed (19.5 min)**.

New qualification specs added and passing:

- `tests/e2e/multitab.spec.ts` — **G10/M06.11**: second tab observes the
  durable job record (`State: running`) mid-run; its `Start` is refused with
  the `already running for this project` notice (Web Locks `ifAvailable`
  gate runs before any record mutation in `runGeneration`); owner completes;
  second tab reload observes `completed`. 2.3 min.
- `tests/e2e/ux.spec.ts` — **G17**: keyboard-only Tab/Enter reaches a
  workflow nav button with a visible `:focus-visible` outline and navigates;
  large-book segment list renders paged (50 rows, `Show 50 more (N hidden)`
  → 100) instead of materializing every player.

Real M09.9 defect found by the new `tests/e2e/subpath.spec.ts` (build below
`/pandrator/`): import worked (Python/worker paths were already relative)
but the narration preview failed — transformers.js probes the root-relative
local model path `/models/kokoro/config.json`, which 404s under a prefix.
Fixed in `src/workers/tts.worker.ts`: the fetch resolver now rebases
root-relative inputs onto the deployment base when the base is not `/`
(root deployments unchanged). Full e2e with the rebuilt worker in progress.

Evidence gathered: `npm run test:tts-real` PASS (backend=wasm, 26.225 s
audio, peak 0.5863, engine init 5,287 ms, synthesis 150,575 ms — G04);
native focused regression `test_text_preprocessor` + `test_source_cleaning`
→ 46 passed (G18); large real Gutenberg EPUBs extracted and validated
(chapter markers, UTF-8, preview text).

M10.9 `web-browser/README.md` written: tested host requirements (headers,
MIME, subpaths, no API), required asset table with measured sizes (WASM
required set 99.2 MiB, WebGPU set 331.6 MiB, staged tree 438.2 MiB, `dist/`
453.7 MiB, Pyodide 12.9 MiB, python package 182 KiB, shell 2.4 MiB),
input/output matrix, generation/export behavior, browser support, offline,
storage, privacy, accessibility, limitations, license/attribution table.
Top-level `README.md` gained a Browser-edition link.

Real-book driver ready: `scripts/run-realbook.mjs` (`npm run test:realbook`)
— persistent profile (restart reopens the same project), incremental JSON
report every sample under `review-notes/soak/realbook-*.json`, auto-resume
and stall-reload watchdog, durable completedSamples read from IndexedDB
(the DOM hint only refreshes at run end), JS-heap + process-tree RSS
sampling, milestones for ≥60 min generated audio (M10.2) and ≥60 min
sustained inference (G14), MP3 book + per-chapter MP3 exports with saved
files, SIGINT/SIGTERM graceful save, stale-profile-Chromium sweep on start.
Fixture staged: Project Gutenberg #43 _The Strange Case of Dr. Jekyll and
Mr. Hyde_ (`tests/fixtures/real/the-strange-case-of-dr-jekyll-and-mr-hyde.epub`,
302,734 bytes, SHA-256
`2fb4cc132937360fedf1548e815188a5ac27cf5b383f523bc181e0234e1eb5c8`,
source https://www.gutenberg.org/ebooks/43.epub.images, public domain) —
139,209 narrative chars by the native extractor → est. ≈2.7 h audio
(≥2 h gate with margin); measured host throughput ≈0.17× real time
⇒ ≈14.5 h wall clock for G14. (An earlier draft staged Gutenberg #215
_The Call of the Wild_, 175,962 chars ⇒ ≈18.4 h wall — replaced with #43
to keep the run affordable while staying above the 2-hour audio gate.)

Memory budget declared before the soak (M10.5; reference machine 2-core
ARM, 11.65 GiB RAM): steady JS heap ≤512 MiB, browser process-tree RSS
≤4,096 MiB, driver ≤512 MiB; blind spot (JS-heap-only for WASM/GPU) stated
in the report structure itself.

Qualification execution (same iteration, continued):

- Full e2e after the subpath fix: **15/15 passed (24.7 min)** —
  `/tmp/web-full3.log`, exit 0 (`FULL_E2E_OK`). Includes the rebuilt
  `subpath.spec.ts` (preview under `/pandrator/` now synthesizes:
  `backend wasm|webgpu` diagnostics visible, no ≥400 responses),
  `multitab.spec.ts` (G10), `ux.spec.ts` (G17 ×2), G15 (8.2 min), G06
  (5.2 min), M09.5 cancel/retry (2.8 min).
- **G19 fresh reproducibility:** `rm -rf node_modules && npm ci &&
npm run check && npm run lint && npm run test && npm run build` from the
  recorded README steps → all green (unit 20, wasm 55, integration 77+1
  skip, build ok) — `/tmp/g19.log` + `/tmp/g19b.log`.
- M10.10: `public/THIRD-PARTY-NOTICES.txt` added (shipped at the site
  root; complements `MANIFEST.json → licenses[]`), linked from README.
- M10.9: README gained the required `## Limitations and known gaps`
  section (WebGPU gate open, audible-listening is human, V1 scope,
  untested browsers, storage-deletion reality, single-owner design).
- **Real-book run launched** (16:15 UTC): `setsid node
scripts/run-realbook.mjs`, PID/PGID 228603 (+ detached chromium group
  228631, both suspendable). Import recorded: **10 chapters, 910 segments,
  139,209 chars** (matches the native extractor exactly); model identity
  pinned (`1939ad2…`, kokoro-js 1.2.1, ORT 1.22.0-dev); generation
  started, first take complete (14.2 s audio), report at
  `review-notes/soak/realbook-20260925T161541134Z.json` (incremental
  every 20 s). Driver fixes along the way: `process.arch` property (not
  a function), RSS sampling (browser tree + driver), pre-soak memory
  budget block, pidfile for group stop/continue.
- During the run, node+chromium groups are SIGSTOPped so `npm run
test:soak` (leg 1: 60 min sustained inference + leg 2: 10 h synthetic
  export, M10.4 fresh) gets the two cores uncontended — launched at
  `/tmp/soak60.log`; SIGCONT resumes the real book without losing state
  (durable takes, G07 semantics).

Next exact action: read soak results → SIGCONT → keep real book free
running; update VERIFICATION (§5 rows) with both artifacts; M12 backlog
triage; start M11 (text-native PDF) while the book generates.

M12 backlog triage (recorded while the real-book run is paused for the
inference-soak window; nothing below is claimed as implemented):

- **M12.1 Multi-voice per chapter** — feasible in V1 architecture (per-
  segment voice fields already exist in generationParams/audit; UI is a
  voice picker per chapter plus export-order verification). Estimate: S.
  Priority: HIGH (most-requested TTS feature).
- **M12.2 Additional languages** — blocked on validated voice packs +
  per-language segmentation/phonemizer validation; model staging already
  keys by language directory (M03.14) and the pinned HF repo
  `Kokoro-82M-v1.1-zh` already contains zh assets. Priority: MEDIUM.
- **M12.3 Community TTS (piper) / voice cloning** — needs a research
  spike with memory+throughput measurements on this host; guide's GPU-
  unload-before-TTS pattern applies. Priority: LOW for V2.
- **M12.4 OCR for scanned PDFs** — separate lazy worker + model; M11's
  PDF path must not mix OCR into the text-native importer. Priority:
  MEDIUM (after M11 proves lazy worker pattern).
- **M12.5 Transcription / subtitles** — same worker-spawn pattern; OUT
  of V1 scope (export UX needs an MP3/SRT decision first). Priority: M.
- **M12.6 Optional local LLM cleanup** — only as an explicitly optional,
  capability-detected pass; must not block the text-native path. LOW.
- **M12.7 Video dubbing** — separate product scope; NOT planned for
  web-browser (native app owns it).

Soak window results (both artifacts written while the real book was
SIGSTOPped, then the book was SIGCONTed at 17:45 UTC and confirmed
progressing — 3/910 segments, 31.9 s audio, `finalState: Generating`,
no error):

- **G14 leg 1 PASS (M10.11):** `review-notes/soak/
tts-soak-20260925T162109326Z.json` — 60 min sustained synthesis, 25
  runs, 655.6 s audio, median synthesis 147,239 ms (max 151,010 ms),
  backend `wasm`, JS heap 10,000,000 B first→last (**growth ×1**).
- **M10.4/G13 PASS (fresh, this iteration):** same command's export leg
  — `export-soak.test.ts` 10 h synthetic → MP3 in **638,571 ms**
  bounded, `Test Files 1 passed`.
- VERIFICATION updated: §5 rows → PASS/RUNNING with exact artifact
  filenames; G13 → "PASS (fresh this iteration)"; G14 → "leg 1 PASS /
  leg 2 RUNNING"; real-book `wallSeconds` caveat documented (subtract
  the ≈5,040 s SIGSTOP pause before quoting ratios).
- Real-book ETA: ≈14.5 h uncontended generation from 17:45 UTC
  (139,209 chars × 0.376 s/char measured), i.e. ≈08:15 UTC Sep 26 plus
  export. Monitoring cadence: peek at the incremental JSON every 1–2 h.

---

## M11.1 text-native PDF import — DONE (2026-09-25 18:10 UTC)

Architecture (single extractor interface = M11.5 delivered with it):

- `src/lib/text/pdf-text.ts` (NEW, pure): line/paragraph geometry
  assembly (blank line on heading-size/gap jumps — TXT paragraph
  convention), `[[Chapter]]` marker insertion (outline titles preferred,
  heading-regex fallback when no outline), `isLikelyScanned`
  (chars < max(50, 30×pages) → clear OCR message).
- `src/workers/pdf-extract.ts` (NEW): pdf.js orchestration — lazy chunk
  (438 kB `pdf-extract-*.js`, `text.worker` stays 22.5 kB), nested
  pdf.js worker via `GlobalWorkerOptions.workerPort` + `?url` asset
  (`new URL(pdf.worker.min-*.mjs, import.meta.url)` — relative-base
  safe), `disableFontFace`/`useSystemFonts`/`verbosity:0` for untrusted
  input (pdfjs v6 dropped `isEvalSupported`), top-level outline → page
  index resolution, `ScannedPdfError` thrown when no text layer.
- `text.worker.ts`: `kind==='pdf'` → extractPdfText → UTF-8 bytes →
  SAME `_pandrator_extract_text` python path (shared native
  `browser_core/api.py extract_text`; `[[Chapter]]` markers preserved →
  shared `text_segments.segment_text` splits). TXT/PDF/EPUB all end in
  the same normalizer/segmenter = one interface.
- `review.ts`: `isPdf` detection, kind `'pdf'`, `pdf_extraction_failed`
  fallback code, title regex strips `.pdf`; ImportStep accept+label
  includes `.pdf,application/pdf`; pre-read budget uses txtMaxBytes.
- Fixtures: `build-fixtures.mjs` gained a deterministic PDF 1.4 writer →
  `sample.pdf` (2 pages, 2 bookmarks) + `scanned.pdf` (no text layer);
  hashes file regenerated; `--verify` passes.

Evidence (second SIGSTOP window ≈18:05–18:09 UTC, realbook resumed
after; state Generating, 24/910 segs at resume):

- `npm run check` 0 errors; `npm run lint` clean;
  `npm run test:unit` **12 files / 67 tests passed** (new:
  `tests/unit/pdf-text.test.ts` 12 tests).
- `npm run build` ✓ lazy chunks as designed (pdf-extract 438.93 kB,
  pdf.worker.min asset 1,265.41 kB, text.worker 22.53 kB);
  `precache-manifest.json` includes BOTH pdf assets (offline M09.6 ✓).
- `npx playwright test tests/e2e/import.spec.ts` → **6/6 passed
  (39.3 s)**: PDF import → summary chars>0, chapters=2 (outline path),
  preview `[[Chapter]]Chapter One`, continue → Review with 2 chapters;
  scanned.pdf → `ScannedPdfError: …no extractable text…`; existing 4
  import tests unregressed.
- Realbook report checked at 18:07: `finalState Generating`,
  24/910 segments, 244 s audio — healthy after both stop/cont windows.
  wallSeconds includes BOTH pause windows (≈5,040 s + ≈240 s).

## M11.2–M11.10 — PDF reading order, M4B writer metadata, qualification (audit iteration 4)

Reading order and layout (M11.2/M11.4/M11.5):

- `pdf-text.ts` gained `groupItemLines`/`renderLineText` (refactor of the
  line assembly), `splitColumns` (two-column detection: gutter gap >
  max(14, 2×font) on ≥40% of multi-word lines, never fewer than 2 →
  left column read fully before right; spanning titles stay left),
  `stripRunningEdgeLines` (top/bottom 12%-band line whose normalized key
  repeats on ≥ max(3, 40% of pages) pages is removed; digits survive in
  keys so `Chapter 1`/`Chapter 2` never collapse together; letterless
  lines share one `pagenum` sentinel so page-number rules strip), and
  rotation handling (`rotation` per item from pdf.js atan2; minority
  rotated fragments = watermarks dropped in grouping;
  `rotatedShare`/`isPredominantlyRotated` → books >50% sideways are
  REJECTED with `RotatedPdfError` + percentage instead of narrated
  scrambled).
- `pdf-extract.ts`: rotation from `transform`, fontSize via hypot,
  pipeline = rotated-reject → strip edge lines → scanned check →
  assemble+mark. Header/footer/hyphenation/column corrections happen
  through the same Review text shown before generation (M11.4 — a
  page-level annotation UI remains backlog).
- Fixtures: `columns.pdf`, `headers.pdf`, `rotated.pdf` added to
  `build-fixtures.mjs` (page = `{columns:[{x,lines}]}` or lines with
  `x`/`rotate`), hashes regenerated, `--verify` passes → all five M11.5
  qualification cases exist (novel `sample.pdf`, running headers, two
  column, rotated, scanned rejection).

M4B writer (M11.6–M11.9):

- AAC via mediabunny + `@mediabunny/aac-encoder` lazy WASM fallback;
  streaming through the shared ByteWriter; `fastStart:false` moov-last.
- Chapters: capture ONLY the sealed tail written during `finalize()`,
  insert `moov/udta/chpl` (byte-identical ffmpeg mov_write_chpl_tag
  layout), rewrite the tail before `close()` — bounded memory, atomic
  publish. mediabunny has zero chapter API → documented muxer adapter
  (M11.8's required isolation) in `m4b.ts`, unit-tested pure helpers.
- M11.7: author (`©ART`) persisted in `ExportManifest.author` (ExportStep
  "Author" input, m4b only); cover art session-only (`covr`, JPEG/PNG
  ≤8 MB via ExportStep file input) — both applied through mediabunny
  `setMetadataTags`.
- `m4b.test.ts` 13 tests: exact chpl bytes, u64 starts, dedupe/cap/title
  truncation, moov tail scan (incl. 64-bit largesize + straggler mdat),
  udta insert/size growth, corrupt moov reject, sealed-tail patching
  arithmetic, moov-not-last rejection, empty-chapters passthrough.

Qualification evidence (this iteration):

- Gates: `npm run check` 0 errors; `npm run lint` clean;
  `npm run test:unit` **13 files / 86 tests passed**; `npm run build` ✓
  (mediabunny+aac-encoder = one lazy chunk, precached for M09 offline).
- `playwright import.spec.ts` **7/7** (incl. new "PDF reading order:
  columns split, running heads stripped, rotated rejected (M11.5)" —
  NOTE: playwright webServer serves the existing `dist/`, rebuild first).
- `playwright m4b.spec.ts` **1/1 (4.0 min)**: pasted 2-chapter book →
  generate → M4B export with author "Ada Narrator" + 1×1 PNG cover →
  download: ftyp first/moov last, chpl v1 layout, count=2, titles
  `Alpha Station`/`Second Light`, `covr` + `©ART` atoms present.
- Independent readers (M11.10 automated portion):
  - **mutagen**: `©nam/©alb/©gen/©ART` ✓, `covr` = valid PNG ✓,
    chapters `[(0.0,'Alpha Station'), (24.2,'Second Light')]` ✓,
    codec `mp4a.40.2` (AAC-LC), 37.59 s, 91.8 kbps.
  - **hachoir**: parses the container, duration 37.589 s (agrees with
    mutagen), MIME video/mp4.
  - Interactive player pass (VLC/Apple Books: chapter nav, seeking,
    multi-hour completion) is a manual step — no GUI player on the
    qualification host; checklist recorded in VERIFICATION §10.
- M11.9: no ffmpeg.wasm anywhere; PCM streams block-by-block; only the
  sealed moov tail is ever held in memory; WAV plan/frame exactness
  remains the sample-accuracy gate (G15), AAC duration lands within one
  1024-sample frame of plan (observed 37.59 s).

Status: M11.1–M11.3, M11.5–M11.9 done + evidenced; M11.4 partial
(cleaned text flows through Review; page-annotation UI = backlog);
M11.10 automated parsers done, interactive player checklist pending a
manual run.

## M12 — expansion backlog (recorded, not started)

Per `static-pandrator.md` §M12: M12.1 preset voices per chapter,
M12.2 additional languages, M12.3 pocket/clone TTS evaluation, M12.4
scanned-PDF OCR (explicitly rejected today via `ScannedPdfError`),
M12.5 transcription/subtitle editing, M12.6 optional local-LLM cleanup,
M12.7 video dubbing. All remain unchecked backlog; no V1/V2 gate depends
on them.

## Format expansion + hardware/efficiency verification (current iteration)

### Input formats — HTML, Markdown, FB2, DOCX

- `pandrator/browser_core/markup_importers.py`: four converters on a
  shared contract — UTF-8 text, blank-line paragraphs, chapter headings
  as `[[Chapter]]Title` marker lines (the TXT contract), **stdlib only**
  (html.parser, re, zipfile, ElementTree) so the same file runs under
  CPython and Pyodide without package loading. Structured failures reuse
  the `ImportedFile.errorType`/`errorCode` taxonomy
  (`import_invalid_markup|fb2|docx`, `import_empty_markup`).
  `MARKUP_SUFFIXES = {.html,.htm,.md,.markdown,.fb2,.docx}`.
- Dispatch: `api.extract_text` routes markup suffixes through
  `markup_importers.convert` before the TXT path. Both layers verified by
  native pytest (`tests/test_markup_importers.py` + dispatch test,
  27 tests) and by parity through the real browser pipeline (e2e below).
- Packaging: `npm run pack-python` shipped the new module into
  `public/python/` (13 files). A cp1252 em-dash byte (`0x97`) written
  into the source by the editing tool broke the Pyodide load (Python 3.14
  defaults to UTF-8 source) — replaced with a proper UTF-8 `—` and
  re-packed; lesson recorded in AGENTS.md.
- UI: `ImportStep` accepts `.html/.htm/.md/.markdown/.fb2/.docx`
  (accept + kind detection); runtime MIME probe could not distinguish
  DOCX from plain ZIP, so suffix dispatch in Python is authoritative.
  `mammoth`/`xlsx` npm routes were deliberately skipped: DOCX is covered
  natively, XLSX is not a book/narration format.
- Also excluded: MOBI (needs decompression beyond stdlib; remains on the
  V2 expansion list) and scanned-PDF OCR (M12.4, rejected with a clear
  message).

### Output formats — TXT narration export + M4A

- `src/lib/text/narration-export.ts` + ExportStep **Download TXT**:
  reviewed text re-emitted with `[[Chapter]]Title` markers (round-trips
  through the TXT/markup import), whole-book or per-chapter scope,
  sanitized filename from the project title. No manifest/prepare needed.
- Export union gained `m4a`: `mp3|wav|m4b|m4a`, no-Nero path
  (`m4a-kind` in export.ts — mediabunny AAC with chapter patching
  compiled out). M4B behaviour unchanged (Nero chpl + moov-tail patch
  still green, m4b.spec passed).

### Hardware offloading — surfaced and verified

- Extracted `src/lib/tts/backend-selection.ts` (preferDeviceFor,
  precisionFor, staged-facts/adapter checks) so the UI and the worker
  share one selection path; 7 unit tests.
- Generate step shows the engine line (`Engine: WASM Q8 …` /
  `WebGPU fp32 …` with the exact backendNote reason);
  `segment-done` events now carry `{backend, precision, backendNote}`
  from the take record and persist them as plain facts in the kv
  snapshot — survives reload as evidence.
- `scripts/run-realbook.mjs` now reads backend/voice out of IndexedDB
  (was scraping UI text → `backend: null`); note the currently running
  soak (started earlier) still holds the old code in memory, so its
  final report keeps `backend: null` — the _next_ run records it.
- `npm run test:tts-real` (real synthesis through the production build)
  **PASS: backend=wasm, 26.225 s audible audio (peak .586/rms .069)**.
  Direct probe confirmed why: this host's headless Chromium has
  `navigator.gpu` absent entirely (`hasGpu:false`) — WASM/Q8 was the
  correct offload, fp32 weights are staged anyway, and the selection
  note says so. Optional `TTS_EXPECT_BACKEND` now fails the script if a
  future environment silently changes the chosen backend.

### Efficiency audit (measured, nothing blocked)

- Threads: ORT bundled `min(4, hardwareConcurrency)` gated on
  crossOriginIsolated — true here (COOP/COEP served), 2 cores engaged;
  `ort-wasm-simd-threaded` is the staged runtime.
- Verification cost: full verify+load overhead ≈ 0.6 s per synthesis
  (vs 167 s synthesis) — not worth weakening M09.4 semantics.
- Bundle: entry ≈ 294 kB; heavy engines are separate lazy chunks
  (kokoro 2.1 MB, pdf 1.27 MB, mediabunny AAC 992 kB) — matches the
  lazy-executables design; the `>500 kB` build note refers to those.
- SW precaches only the shell; model set is runtime-cached by manifest
  revision (M09.6 design, confirmed in `dist/sw.js`).
- Pyodide, engine handle, and voice bins are memoized; Listen/Review
  lists are paged (`ux.spec` proves the paged render).
- Easy-win found and knocked out: a bare `npx vitest` used to pick up
  Playwright e2e specs and explode — root `vitest.config.ts` now
  defaults to the unit suite.
- Segmentation stays at the shared Kokoro policy (216 chars target);
  raising it would change desktop+web take granularity at once — not an
  untargeted win.

### Qualification evidence (this iteration)

- `npm test`: **93 unit / 20 wasm parity / 77 integration (+1 skip)** ✓
- `pytest pandrator tests`: **27 passed** (11 markup + dispatch + 15
  existing) ✓
- `npx playwright test`: **24/24 across the whole e2e suite** —
  import.spec 12 (incl. 5 new markup tests asserting the shared
  contract 196 chars / 2 chapters / 3 segments, plus a review→TXT
  download round-trip), tts.spec real WAV, m4b.spec Nero chapters,
  shell/ux/offline/multitab/subpath 10 (offline suite 18 min, SW
  precache of the new chunks verified end-to-end) ✓
- `npm run test:tts-real`: PASS backend=wasm (above) ✓
- `npm run check` 0 errors; `npm run lint` clean (prettier now ignores
  `tests/fixtures/generated/` — deterministic bytes must never be
  reformatted); `node build-fixtures --verify` 13 fixtures unchanged ✓
- Soak (live): real book (`dr-jekyll-and-mr-hyde.epub`, 139,209 chars →
  10 chapters / 910 segments) at **361/910 segments, 0 incidents**;
  `dist/` must not be rebuilt until it finishes (AGENTS.md rule), so the
  deployed build carries everything except a behaviour-identical lint
  refactor of backend-selection — rebuild after soak.

Known limitations (honest): GPU offload remains unproven on real GPU
hardware (host has none — recorded as environment-blocked per the
checklist rule, with the probe + expectation hook in place to catch it
the moment a GPU browser appears); M4A and TXT export not yet exercised
by the full-book soak (e2e covers both).

## M11.4 page provenance + M12.1 preset voices (audit iteration 5, 2026-09-26)

Milestone: M11.4 (checked) + M12.1 (checked, first M12 item taken)
Status: implemented; §8 gate battery in flight (final numbers appended
when it finishes)

### M11.4 — page-based review

- `src/lib/text/pdf-text.ts`: `buildMarkedText` prefixes every
  non-empty PDF page with `[[Page]]<1-based>`, numbering by true page
  index so empty pages do not shift the provenance.
- `src/lib/text/page-provenance.ts` (new): `consumePageMarkers` runs
  only for PDF imports (`isPdf` gate) — strips marker blocks and
  embedded markers, stamps `sourcePage`, promotes a dropped marker
  segment's boundary pause onto its neighbour, keeps the shared source
  object for chapter membership. Marker-only opening chapters are
  dropped as phantoms and ordinals renumbered contiguously.
- `SegmentRecord.sourcePage?: number` (optional; legacy rows unchanged
  — record schema untouched; `segmentSignature` covers it via the
  shared effective-settings field list only where it belongs).
- Review UI: `review-page-filter` select (PDF projects only), `p.<n>`
  badge per segment (`review-segment-page`), split/merge/edit actions
  remain available under the filter; a chapter emptied by the filter
  still shows (empty state), never errors.
- Evidence: unit `page-provenance.test.ts` (6) + `pdf-text.test.ts`
  (20 incl. 2 page-marker cases); integration PDF consume + txt-gate
  tests; e2e `import.spec` sample.pdf asserts badges 1..2, filter
  options, and filter correctness in the built app.

### M12.1 — preset voices per chapter/segment

- `SegmentRecord.voiceOverride?: string` (optional, legacy-safe).
- `effectiveSettings(segment, settings)` in `manifest.ts` is the single
  layering point: the override wins over the run's voice.
  `segmentSignature` callers (engine loop, resume/skip via
  `matchingTake`, commit `currentSignature`, ListenStep desired
  signature) all pass effective settings, so a voice change goes stale
  exactly like a text edit.
- `take.voice`/`take.speed` now record the effective values used
  ("retain exact voice settings per take"), not the run defaults.
- `setSegmentVoice` / `setChapterVoice` in `review.ts` (idempotent,
  returns changed count; text revisions untouched).
- Review UI: chapter-summary voice select (`review-chapter-voice`,
  Run default + `PRESET_VOICES`) and segment-edit voice select
  (`review-segment-voice`); mixed chapter voices render as the neutral
  "Run default".
- Evidence: integration `generation.test.ts` M12.1 (synthesis receives
  the per-segment voice, the take records it, signatures match, resume
  skips); `export.test.ts` M12.1 (mixed-voice takes export in ordinal
  order, sample-for-sample PCM positions); e2e voice flow in
  `import.spec` (chapter apply → segment edit → clear → mixed state).

### M12 backlog status after this iteration

- [x] M12.1 (this section). [ ] M12.2 languages, [ ] M12.3 pocket/clone
      evaluation, [ ] M12.4 OCR, [ ] M12.5 transcription, [ ] M12.6 LLM
      cleanup, [ ] M12.7 video dubbing — open by choice; no V1/V2 gate
      waits on them.

### §8 gate battery — final results (2026-09-26 00:15–01:15 UTC)

- `assets:prepare`/`check`/`lint`/`test:unit` (101)/`test:wasm` (20)/
  `test:integration` (83 + 1 env-gated skip)/`build`/`test:e2e`
  (**25/25 in 33.7 m**, offline suite 18.4 m) — **all EXIT=0**.
- G13 `EXPORT_SOAK=1`: 10.05 h → 289 MB MP3 in 708 s (51.1× realtime),
  heap +57 MB — PASS.
- G04 `test:tts-real`: PASS `backend=wasm 24 kHz peak=0.586 rms=0.069`
  (human audible listen still pending).
- G18 native focused pytest: **80 passed + 2 subtests**
  (`test_browser_text_pipeline`, `test_web_dispatch`,
  `test_audiobook_chunking`). The older note referencing
  `tests/test_markup_importers.py` is stale — those cases live in
  `test_browser_text_pipeline.py`.
- Deviation logged: the battery's `build` ran while the real-book soak
  browser was active (§8 ordering conflicts with the AGENTS.md
  do-not-rebuild-during-soak rule). No incident recorded (SW cache,
  no tab reload); final `npm run build` repeats after soak completion.
- New docs: `review-notes/browser-audiobook-verification.md` (§7 matrix
  G01–G19 with statuses) and `review-notes/browser-audiobook-delivery-
report.md` (§11 template). Checklist boxes updated: M00.1, M00.3,
  M00.4, M11.4, M12.1. Soak completion + final dist rebuild + cold
  `npm ci` (G19) remain for the next update.

---

## G14 real-book soak closure + audit iteration 6 (2026-09-26)

### Soak stall root cause and fix

The 15.9 h soak stopped at 907/910 with the job `interrupted` and eight
auto-resume incidents. Root cause: the last three segments' model output
peaked at 1.0019–1.1528 and `src/workers/tts.worker.ts` threw
`model peak ... exceeds [-1, 1]; conversion would clip` on every attempt —
a deterministic failure loop (downstream `encodeWavPcm16` already clamped,
so the throw was harsher than the real conversion path).

Fix: `src/lib/tts/pcm.ts` — `sanitizeModelAudio()` scales the whole
buffer when `|peak| > 1` (preserves ≤1 invariant, never clips, keeps
waveform ratios, records `normalizedFrom`); worker stores
`peakNormalized` on the take. Tests: `tests/unit/pcm.test.ts` (4).
Battery after fix: svelte-check 0, lint clean, unit **105/105**,
integration **83 + 1 skip**, wasm 20/20, build 17.9 s.

### Driver defects found by the soak (fixed)

- `run-realbook.mjs` compared `state === 'completed'` but the DOM says
  `Completed` → loop never exited; now case-insensitive.
- Chapter downloads clicked `.first()` "Download" — always the book's
  record row (records render one row each); now resolved from the
  durable export record (kv `exports:<projectId>`, newest ready by
  `createdAt`). App chapter planning was correct; all 10 chapter MP3s
  now distinct (md5 unique 11/11), byte sum = 1.000× book.

### G14 evidence (PASS)

- Sustained inference: `realbook-20260925T161541134Z.json` — 15.9 h,
  2,518 samples, wall60 `17:43:47Z`, audio60 `23:57:07Z`, heap steady
  10 MiB (budget 512), driver RSS ≤147 MiB.
- Completion: `realbook-20260926T091443538Z.json` — ok:true,
  910/910, 8,627.4 s (2.40 h) audio, wasm/q8 af_heart, book MP3
  139,779,072 B, 10 chapters, 0 incidents, heap 45 MiB.
- Artifacts: `review-notes/soak/realbook/*.mp3` + five report JSONs
  (evidence chain, none deleted).

### Milestone sweep

- M00.2 source-map reading recorded (table in M00 section) ✓
- M10.1–M10.5, M10.7–M10.13 ticked with evidence; M10.6/M00.5 stay
  open (WebGPU hardware only).
- G14 → PASS in verification matrix; delivery report real-book section
  rewritten with final numbers + both bug fixes; G19 → PASS (fresh
  `npm ci` 09:27 UTC).
- Post-fix battery: check/lint/unit 105/integration 83+wasm 20/build
  exit 0; see the audit-iteration entry below for the final e2e state.
- Checklist sweep: §6 rows swept 2026-09-26 — **127 checked, 15 open**
  (re-verified by grep): WebGPU hardware (M00.5, M03.4, M03.5, M10.6),
  human listen (M03.3, M03.9, M08.10, M08.14), two-player matrix
  (M11.10), M12.2–M12.7 backlog.

## Audit iteration 2 — full §8 battery, G15 root cause, doc reconciliation (2026-09-26)

- **Cold reproducibility chain (G19):** `npm ci` (exit 0, 09:27 UTC)
  → assets:prepare → check → lint → unit 105 → wasm 20 →
  integration 83+1 skip → build → e2e — all exit 0
  (`soak/battery-20260926.log`). lint re-run clean after doc/test
  edits.
- **G15 warm race found and fixed:** the chain e2e was 24/25 — G15
  failed twice (two chain runs) at the service-worker controller wait
  with pre-reload state `{installing:true}` — the settle predicate
  could pass while an install was still in flight, so the reload ran
  uncontrolled. `tests/e2e/offline.spec.ts` now settles strictly on
  `active.state === 'activated'`, samples registration state up to
  the reload, and performs one documented recovery reload (the app's
  own status line: "reload once to finish installing") before
  requiring control. Diagnosis chain: Playwright trace (single
  `Service-Worker: script` fetch, no update check at reload) → error
  context snapshot → state sampling. Recorded as VERIFICATION.md
  §7.5.
- **Final e2e: 25/25 passed (29.1 min)** with the fix; G15 journey
  8.2 min on the first reload (retry path not taken). Log
  `soak/e2e-final-20260926.log`.
- **Fresh G04 automated evidence:** `npm run test:tts-real` PASS —
  wasm, 26.225 s, peak 0.5863, rms 0.0691, engine 5,333 ms,
  synthesis 151,116 ms (`soak/tts-real-20260926.log`). Gate stays
  OPEN only for the human listen.
- **Doc reconciliation:** `web-browser/VERIFICATION.md` refreshed
  (header, §2 command table, G02/G03/G04/G13/G14/G18/G19 rows, §5
  real-book completion, §7 defects 3–5, §8 blocked list, §10
  counts); delivery report now states `Implemented release:
incomplete candidate`, lists G12 as PARTIAL (audible), full open
  checkbox list, and final post-fix verification numbers; verification
  file G19 → PASS, G12 → structural/open split, run summary rewritten
  with fresh battery.
- One tooling mistake during diagnosis: an e2e re-run launched from
  the repo root (`npx --config ...`) broke m4b's cwd-relative
  `test-results/` read (ENOENT) — not a product defect; re-ran from
  `web-browser/` per AGENTS.md.

## Audit iteration 3 — verdict parseability proven (2026-09-26)

- **Root cause of "Judge verdict could not be parsed":** the delivery
  report's §11 template labels had drifted twice. This iteration's
  inspection found the report carrying **19 column-0 label lines vs
  the template's 15** — (a) `Install, build, and preview commands
(from the repository root):` (parenthetical suffix on an exact
  label, introduced while fixing an earlier missing-"and" defect) and
  (b) a stray multi-line `Post-fix verification (2026-09-26: ...):`
  pseudo-label between `Known limitations:` and `Next milestone`.
  The judge extracts the verdict by matching those labels.
- **Fix:** label restored byte-exact (`Install, build, and preview
commands:` with the "run from the repository root" note moved into
  the section body); the post-fix verification content folded in as
  bullets under `Existing application regression results:`; top
  summary line now also names G12 alongside G04/G05/M11.10 so the
  held-open list matches the failed/blocked section exactly.
- **Proof, now reproducible:** two checkers added:
  - `review-notes/soak/check_delivery_report_format.py` — parses
    §11 from `static-pandrator.md`, compares labels (first-colon
    text) in order, validates `Implemented release:` value ∈ {V1, V2,
    incomplete candidate}. BEFORE fix: MISMATCH (19 vs 15, shown
    with diff). AFTER fix: `EXACT MATCH ... VERDICT VALUE:
'incomplete candidate' (valid)`, exit 0.
  - `review-notes/soak/check_report_consistency.py` — G01–G19
    statuses across `web-browser/VERIFICATION.md`,
    `browser-audiobook-verification.md`, and the delivery report's
    failed/blocked list. Initially found G12 wording drift (web
    PARTIAL vs review-notes OPEN) → reconciled to PARTIAL (matches
    the file's own vocabulary) → now `CONSISTENT — non-PASS gates
['G04','G05','G12'] agree in all three docs`, exit 0.
- **Fresh authoritative evidence on the final tree:** check 0, lint 0,
  unit 105/105, wasm 20/20, integration 83+1 (`soak/iter3-fast-
battery.log`); full e2e re-run **25/25 (29.2 min), exit 0**
  (`soak/e2e-iter3-20260926.log`) — G15 warm again controlled on the
  first reload; tts-real PASS from earlier the same day (unchanged
  dist). Checklist counts re-verified: 127 checked / 15 open by
  design (WebGPU hardware ×4, human listen ×4, two-player matrix,
  M12.2–M12.7).
- AGENTS.md now records the byte-exact-label rule and both checker
  commands so future report edits cannot regress parseability.

## Audit iteration 5 — goal2 clauses + ODT input + SRT output (2026-09-26)

Active goal objective: "add more common types to input and output.
verify more workflows with testing, (keep testing data small to avoid
time waste), verify that the right hardware is doing the right job,
knock out any easy efficiency wins". Clause-by-clause:

- **More input types — ODT** (`pandrator/browser_core/
markup_importers.py`): `odt_to_text` reads `content.xml` from the ODF
  zip with stdlib `zipfile` + `ElementTree` only (no new deps, same as
  DOCX). `text:h` headings plus `Heading 1/2/Title`-style paragraphs
  → `[[Chapter]]` markers; `text:span`/`text:a` markup flattened to
  visible text (links keep their text, drop the URL — narration must
  never read a URL aloud); `text:s` counted spaces, `text:tab` /
  `text:line-break` → single spaces (`_ODT_CHAPTER_STYLES` mirrors the
  DOCX heading-style table incl. LibreOffice `Heading_20_N`
  spellings). Failures reuse the taxonomy as `import_invalid_odt`;
  empty conversions raise the same `import_empty_markup`. Dispatch,
  UI accept list, and the M05.2 budget pre-check treat `.odt` as a zip
  archive (64 MiB limit) alongside EPUB/DOCX. `MARKUP_SUFFIXES` now
  covers 7 suffix spellings.
- **More output types — narration-timed SRT** (`src/lib/text/
subtitles.ts` + ExportStep **Download SRT**): one cue per selected
  ready take, start/end computed from the _same_ `planExport` frame
  offsets the audio export consumes (`framesToMs` at the metadata
  boundary per M08.11), so pauses land inside gaps and cues never
  overlap. Scoped to whole-book or one chapter like the TXT export.
  Requires ready takes (unlike TXT, which needs only reviewed text);
  the refusal names the blocking segment ids (first three). This is
  derived cue timing only — M12.5 scoped subtitle _editing_ stays out
  (no inference, no change to take semantics).
- **More workflow tests, still small data** — shared 196-char / 2-
  chapter / 3-segment narration payload reused byte-for-byte, so the
  new coverage adds zero new test-data weight: new ODT fixture
  (`narration.odt`, 817 B) joins the uniform markup contract in
  `import.spec.ts` (now 5/5, 15/15 spec incl. the ODT case at 7.2 s);
  native `test_browser_text_pipeline.py` +3 ODT tests (headings +
  counted spaces + links + styles + tab/breaks; non-zip + missing-
  content.xml rejections → file now 34 tests; focused native run
  **87 passed + 2 subtests**); new `subtitles.test.ts` 3/3 (overlap-
  free timing, pauses excluded, refusals); export integration +2
  (exact SRT bytes incl. the 300 ms pause offset, missing-take
  refusal naming `seg-1`).
- **Right hardware** — re-verified fresh: `test:tts-real`
  `TTS_EXPECT_BACKEND=wasm` → **PASS backend=wasm** (26.225 s,
  peak 0.5863, rms 0.0691, engine 5,227 ms, synthesis 150,595 ms);
  the 7-case `chooseInitialBackend` table still covers the WebGPU-
  present paths by unit. Real-WebGPU stays environment-blocked (G05).
- **Efficiency** — no new win this pass (checked: subtitles.ts rides
  the existing static `ExportStep` import alongside narration-export —
  ~2 kB of cue formatting, no new chunk, no new dependency; audio
  chunking policy untouched per the shared-policy rule). Nothing
  touched for the sake of a claimed optimization.

Evidence (fresh 2026-09-26): repacked `public/python` + `dist/python`
(odt_to_text in staged bundle, verified), `fixtures --verify` 14/14
unchanged (prettier-safe), production rebuild ok (17.4 s), check 0
errors, lint clean, unit **108/108** (17 files), wasm 20/20,
integration **85+1**, native focused **87+2**, targeted
`import.spec.ts` **15/15** (1.7 min), tts-real PASS backend=wasm.
Docs synchronized (README matrix + scope, both verification docs'
G02/G03/G12/G18 rows + command table, delivery report inputs/outputs

- counts). §11 labels untouched — checkers re-run below.

## Audit iteration 4 — goal2 clauses + UTF-16 input types (2026-09-26)

Active goal objective: "add more common types to input and output.
verify more workflows with testing, (keep testing data small to avoid
time waste), verify that the right hardware is doing the right job,
knock out any easy efficiency wins". Clause-by-clause:

- **More common types** — prior iteration added HTML/Markdown/FB2/DOCX
  inputs, TXT narration export, and M4A output (section above). This
  iteration adds **BOM-marked UTF-16/UTF-32 TXT input** plus UTF-16
  HTML/Markdown (FB2 already honored its XML encoding declaration via
  raw-byte `ET.fromstring`): shared `decode_text`/`bom_codec` in
  `pandrator/browser_core/markup_importers.py`, used by both the TXT
  and markup paths; missing-BOM non-UTF-8 still fails with the
  structured `txt_not_utf8` error (message names the codec).
- **More workflow tests (small data)** — native `tests/
test_browser_text_pipeline.py` +4 tests (UTF-16LE/BE + UTF-32LE/BE
  TXT round-trips keeping `[[Chapter]]` markers, corrupt-BOM rejection,
  UTF-16 markdown+HTML, UTF-16 FB2) → 31 tests in the file, focused
  native run **84 passed + 2 subtests**. Browser: new e2e
  `UTF-16 TXT import (byte order mark) lands in Review with chapters
intact` (inline buffer, no fixture file — smallest possible data).
- **Right hardware** — re-verified fresh: `test:unit` includes the
  7-case `chooseInitialBackend` decision table (WebGPU when available;
  forced/probed/fallback WASM paths; note ordering) and
  `test:tts-real` PASS **backend=wasm** (this host's headless Chromium
  has no `navigator.gpu`, so WASM/Q8 was the correct offload;
  `TTS_EXPECT_BACKEND` fails the run on silent change). Real-WebGPU
  run stays environment-blocked (G05), honestly reported.
- **Easy efficiency wins** — prior audit + vitest default-suite win
  stand (bundle/lazy-chunk numbers above); no safe new win identified
  this pass, nothing touched for the sake of a claimed optimization.

Evidence (fresh 2026-09-26): repacked `public/python` (bom_codec in
`dist/python`), production rebuild, `soak/battery-iter4-20260926.log`
(check, lint, unit 105, wasm 20, integration 83+1, fixtures --verify,
native pytest 84+2, test_lanes check — 8 stages EXIT=0),
`soak/e2e-iter4-20260926.log` **26/26 in 29.3 min**, tts-real PASS
backend=wasm, docs synchronized (README input matrix, both
verification docs' G03/G18 rows, delivery report inputs + counts).

## WebGPU hardware verification follow-up — 2026-09-26

Milestone: G05 / M00.5 / M03.4 / M03.5; GPU portion of M10.6.
Status: passed on Windows Edge 154.0.4258.37 / NVIDIA RTX 3070.

The current WSL x86_64 host differs from the original ARM qualification
host. `nvidia-smi` exposes an RTX 3070 through `/dev/dxg`; native Windows
Edge supplies the hardware WebGPU adapter. Tested with an isolated temporary
profile, no forced-software or GPU-support override flags.

Files changed: browser capability/backend probes, TTS worker/client fallback,
generation precision metadata, focused regressions, `test:webgpu` runner,
and verification documentation. Evidence and exact source/build hashes:
`web-browser/WEBGPU-VERIFICATION.md` and
`web-browser/tests/webgpu-hardware-20260926.json`.

Real inference/browser checks performed: WebGPU FP32 generated 5.725 s audio
with 2,088 compute dispatches / 650 queue submissions on a non-fallback NVIDIA
Ampere adapter. Forced WASM Q8 generated 5.700 s with zero GPU calls. A damaged
FP32 model reproduced the old unrecoverable-session error; after the fix, the
UI restarted the worker and produced real WASM audio (6.275 s). The next
preview also passed without repeating the failed GPU load.

Commands and results:

- `npm ci`: dependencies installed; existing dependency audit reports five
  vulnerabilities; no dependency upgrades were made in this task.
- `npm run build`: passed (existing Vite/Pyodide warnings).
- `npm run check`: zero errors/warnings.
- `npm run lint`: passed (eslint and prettier).
- `npm run test:unit -- tests/unit/backend-selection.test.ts tests/unit/tts-client.test.ts tests/unit/kokoro-adapter.test.ts`: 20 passed.
- `npm run test:integration -- tests/integration/generation.test.ts`: 10 passed.
- Windows Node: `TTS_CDP_ENDPOINT=http://127.0.0.1:9225 node scripts/run-webgpu.mjs`: passed against the production build.
- `python3 review-notes/soak/check_delivery_report_format.py`: exact 15 labels.
- `python3 review-notes/soak/check_report_consistency.py`: gates agree; only G04/G12 remain non-PASS.

Known limitations: one GPU/browser configuration and short inference samples.
No full-book GPU endurance, offline GPU or human audio-quality checks in this
follow-up. Full browser/Python suites were not rerun. Automatic fixture rebuild
changed ZIP compression bytes on this host; those unrelated tracked fixture
changes were restored. The original specification/checklist is unchanged.

Next exact action: human listening and the two-player M4B check for release
sign-off; additional GPU/browser qualification if broader support is desired.


## Static maintenance: shared Python boundary and packaging (2026-09-26)

The portable core now imports through canonical `pandrator` package paths.
Native source-cleaning exports load on demand, preserving their existing names;
the browser no longer installs an isolated package loader or swallows native
provider import failures. A standard-library packer produces one deterministic,
hash-checked archive, consumed by both CPython parity runners and Pyodide.

Focused native/shared/lane checks: 178 passed. CPython/Pyodide parity: 20 passed.
Packaging integrity: 5 passed. Offline accounting integration: 6 passed.
Production import/subpath browser checks: 16 passed, including actual synthesis.
Fixture ZIP bytes are now independent of zlib versions; all fixtures/hashes were
regenerated together, and normal builds no longer modify them.

The broader maintenance work remains active. See
[static-maintenance-plan.md](static-maintenance-plan.md) for remaining runtime,
worker, offline-cache and CI work; this entry does not change release gate status.


## Static maintenance: speech lifecycle and setup reuse (2026-09-26)

Speech requests now queue behind one active inference. Cancellation terminates
inference and settles queued work immediately; worker crashes settle the active
request and preserve queued work for a fresh worker. Retired-worker messages
cannot settle a retried request. Preview cancellation remains available during
inference, and failed WebGPU initialization retains the bounded WASM recovery.

Successful manifest loading, backend selection and asset verification are reused
within the worker. Cache removal/controller changes invalidate setup before its
next request. New workers still verify cached bytes before loading them.

Validation: 15 worker/lazy-engine unit tests and 16 generation/offline integration
tests passed; type checking, lint and production build passed. Real-model smoke
with service workers disabled produced 26.225 s of audio on both runs: cold
initialization 1601 ms, inference 29392 ms, 19 model requests; warm initialization
0 ms, inference 28811 ms, zero model requests. These are observations, not portable
performance thresholds. Production-browser corruption/cache-removal recovery,
download cancellation/retry, and active-inference cancellation/retry all passed.

Dependency integration, offline cache/version robustness, CI and final combined
qualification remain in [the maintenance plan](static-maintenance-plan.md).


## Static maintenance: public speech runtime integration (2026-09-26)

The static application now uses a small public-API Kokoro adapter with explicit
local model/voice/runtime paths. Removed six minified string patches, the Vite
transform and the worker's global fetch resolver. Token overflow raises a clear
error instead of silently truncating narration. Dependency staging validates
versions and local package hashes. ONNX's external-WASM export keeps runtime
binaries out of the shell precache; both backends account for their actual JSEP
runtime assets.

24 focused tests, type checking, lint, staging integrity and the build passed.
Production G15 offline import/synthesis/generation/export/resume and subpath
synthesis passed. Hardware WebGPU, forced WASM and failed-GPU-session recovery
passed again; see `web-browser/tests/static-runtime-hardware-20260926.json` for
source/build hashes and measurements. Cache/version robustness and CI remain in
[the maintenance plan](static-maintenance-plan.md).


## Static maintenance: asset integrity, independent caches and CI (2026-09-26)

Runtime manifests now validate safe paths, unique entries, hashes and byte sizes;
required assets cannot silently disappear from a selected model set. Model staging
uses pinned upstream digests and rejects corrupted cached bytes even if a local
manifest is rewritten to match them. Manifest output no longer contains a date
that would invalidate caches without an asset change.

Python, Pyodide and model caches now have independent manifest-derived versions
and deployment-scoped names. Incomplete shell installs fail; updates wait for
active tabs to close. Cache adoption deduplicates overlapping work, retries
failures and completes before removal. Offline readiness publishes only the
complete inventory and includes Python/runtime byte estimates.

17 manifest/service-worker unit checks, one staging-corruption check, nine offline
integration checks, type checking, lint and production build passed. Four browser
checks passed for full offline generation/export/resume, corrupted-cache recovery,
canceled downloads and subpath synthesis. A fifth browser test confirmed that a
Python-only update waits for the active tab, then replaces Python while retaining
the existing model download.

`.github/workflows/static-browser.yml` now covers native/shared regressions,
packaging and fixtures, browser suites, and real cold/warm CPU synthesis. YAML was
parsed locally; no hosted CI run is claimed. Final combined qualification and a
single current verification entry point remain in the maintenance plan.

## Static maintenance qualification — 2026-09-26

Current architecture, repeatable commands and qualification results are collected
in [web-browser/MAINTENANCE.md](../web-browser/MAINTENANCE.md). This supersedes
intermediate maintenance counts above without changing historical release gates.
Native regressions: 178 passed. Browser suites: 127 unit, 20 packaged Python/WASM
parity and 89 integration passed; opt-in long export soak skipped. Types, lint,
asset/fixture integrity and targeted native lint/types passed. Final hardware
verification passed on Edge / RTX 3070, including forced CPU and failed-session
recovery; evidence records the production worker and source hashes.
Human listening gates G04/G12 remain open. Hosted CI execution, long soaks and
additional browser/device qualification are not claimed.

Final production Chromium run: **30 passed (7.9 minutes)**. Real CPU cold/warm
run passed: 19/0 model requests, 1913/0 ms initialization, 26.225 s audio both.
Maintenance implementation and focused qualification are complete; see the
current report for remaining release/dependency/coverage limits.

## Firefox crackling report — 2026-09-27

User reproduced typed text `eyo whats up buddy bopy.` in Generate on Firefox,
WebGPU/fp32, af_heart. Diagnostics reported output peak 5,338,938.5 normalized
to 1.0. The previous sanitizer accepted arbitrary finite amplitudes, concealing
numerically corrupted inference as a successful take. It now rejects peaks
above 2 (6 dB headroom), while retaining modest overshoot normalization. The
existing GPU error path replaces the worker and retries on WASM; invalid WASM
output fails instead of being committed. This does not claim a Firefox GPU
kernel/driver fix or detect all possible speech-quality failures.

Validation: `npx vitest run --config vitest.unit.config.ts tests/unit/pcm.test.ts
tests/unit/tts-output.test.ts tests/unit/tts-client.test.ts` — 20 passed.
Worker tests inject the reported magnitude on both backends: no synth-result
is published, and GPU failure requests the fresh-worker fallback. `npm run
check`, `npm run lint`, `npm run build` and `git diff --check` passed. Real
production typed-text Generate -> WAV export on WASM produced 52,200 samples;
a temporary independent Whisper tiny.en recognizer recovered the sentence
with spelling differences. This is intelligibility evidence, not human listening
qualification. Firefox's failing GPU execution was not reproduced locally.
Existing saved bad takes require Listen -> Regenerate; WASM q8 is an immediate
workaround. No project data was removed and no dependencies added to the app.

## Firefox GPU correction — 2026-09-27

The user explicitly requested actual Firefox GPU operation, not a CPU retry.
Reproduced numerical corruption in an isolated native Windows Firefox 156.0.1
profile on the RTX 3070 with the same text. Disabling the old runtime's grouped
convolution optimization and changing tensor layout did not resolve it; those
experiments were discarded. With identical model/voice/token inputs, ORT 1.30.0's
native WebGPU provider returned normal audio and actual GPU dispatches.

Pinned `onnxruntime-web` and `onnxruntime-common` 1.30.0, selected the public
`onnxruntime-web/webgpu` export through Vite, and staged its matching Asyncify
binary/module pair for both backends. No minified patch or Firefox special case
ships. Shared native Python and model weights were not changed for this fix.

Added `npm run test:firefox-gpu` using an isolated visible Firefox profile and
real GPU instrumentation plus the typed-text Import -> Generate path. It passed
with webgpu/fp32, 2,654 dispatches / 686 submissions, zero GPU errors, 52,800
samples at 24 kHz and peak 0.607641; **no CPU retry**. Independent recognition
recovered the user's sentence with spelling differences. Evidence and usage:
`web-browser/FIREFOX-VERIFICATION.md` and `tests/firefox-webgpu-20260927.json`.

`npm run check`, `npm run lint`, production build and `npm test` passed (130 unit,
20 WASM parity, 89 integration; long soak skipped). Archive/runtime/model checks
passed. Windows Edge hardware regression passed GPU, forced CPU and error
recovery. Real CPU cold/warm check passed: 19/0 model requests, 2492/0 ms setup.
Original human-listening release gates remain unchanged. Existing saved crackling
takes need regeneration after the waiting service-worker update activates.

Final runtime compatibility browser run: **6 passed (5.9 minutes)** across
offline generation, corrupt-cache recovery, download/inference cancellation,
real preview WAV and URL subpath. Firefox evidence hashes match current sources
and build. No commit or deployment performed.

## What you review is what you hear — 2026-09-27

Implemented shared SpeechPreview for Import's first saved segment and Review's
selected segment. Removed the separate raw-paragraph preview slicer. Review shows
edited text and exact saved speech text with pronunciation replacements; previews
honor assigned voices and share project voice/speed/quality settings with Generate.
Changes clear obsolete preview audio and cancel obsolete in-flight requests.

Speed now travels through the shared request builder, client protocol and worker
into Kokoro. Non-default-speed take signatures distinguish formerly unapplied
speed settings, while normal-speed signatures remain compatible. Take runtime
metadata now correctly records ORT 1.30.0. A real UI test additionally exposed and
fixed nested Svelte rule proxies reaching IndexedDB (copy rule objects before
persisting). Original source bytes remain untouched.

Validation: npm check/lint/build passed; npm test passed 131 unit, 20 Python/WASM
parity, 90 integration with one opt-in soak skipped; two additional settings and
legacy-signature unit checks passed. Sixteen import browser cases passed. The
first new speech test exposed the rule persistence bug; after fixing it, the
reviewed-speech and both preview/cancellation tests passed (3 in 1.3 minutes).
An unrelated existing localhost server stopped during the first run; the rerun
used Playwright's managed server. No clean all-project qualification is claimed.

Native Windows Firefox hardware test passed actual GPU dispatches plus Review
replacement -> preview at 1.5× -> full generation, with no CPU retry. Independent
Whisper recognition recovered the expected reviewed phrase. Chromium additionally
proved faster playback duration, identical preview/generation requests for edited
text and assigned voice, and correct persisted speed. Evidence:
web-browser/tests/reviewed-speech-20260927.json. Native Python was not changed.
Original human-listening gates and long-soak limits remain; no commit/deployment.

### 2026-09-27 — Whole-book reliability and bounded routine testing

Implemented batched durable-progress metadata reads, correct take selection when
Generate regenerates/reuses settings, startup recovery before workflow controls,
and recovery of interrupted streaming exports from their actual `kv` records.
Native Pandrator was unchanged in this pass. Regression checks: 133 unit tests,
93 integration tests, two focused browser tests, type/lint/build checks passed.

The complete 910-segment book generated on native Firefox WebGPU/fp32 and resumed
after closing the tab without duplicating saved takes. Whole-book WAV/MP3 and
nine chapter MP3s completed. The final optional chapter-export test was stopped
after the user clarified that tests should not be this large. Routine checks
will use short fixtures; full-book runs and long soaks are opt-in. A separate
synthetic ten-hour export had already passed with bounded heap/ArrayBuffer growth.

See `web-browser/WHOLE-BOOK-VERIFICATION.md` and
`web-browser/tests/whole-book-firefox-20260927.json` for measurements, exact checks,
and limits. Quick WAV boundary/pause and MP3 duration checks passed; no full audio
decode/transcription or human listening signoff was performed. G04/G12 remain open.

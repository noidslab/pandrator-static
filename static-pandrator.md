# Pandrator browser audiobook implementation checklist

An execution guide for a coding agent. Work through the numbered milestones in order. Implement and verify each milestone before marking it complete. The default finish line is **V1: a usable, entirely local EPUB/TXT-to-audiobook application served as static files**.

This document describes work to do. It does not claim that the browser application already exists.

## 1. Objective and finish line

Build an application where a person can:

1. Open an HTTPS website without installing Python, a desktop application, or a model server.
2. Import an EPUB, UTF-8 text file, or pasted text.
3. Review cleaned text and chapter boundaries, and correct the narration text.
4. Choose an English preset voice and hear a preview.
5. Generate narration locally on their computer.
6. Pause, close the tab, reopen the application, and resume unfinished work.
7. Listen to individual segments and regenerate selected passages while retaining earlier takes.
8. Export a complete MP3 audiobook and chapter audio files.
9. Continue using previously downloaded capabilities offline.

**Closing the tab stops execution.** Resume means restarting from saved completed segments after reopening. Never imply that a service worker can reliably continue an hours-long generation job after the page closes.

### Scope decisions

| Area                 | V1 requirement                                                | Later work                                          |
| -------------------- | ------------------------------------------------------------- | --------------------------------------------------- |
| Target platform      | Current desktop Chrome and Edge; record exact tested versions | Safari, Firefox, mobile                             |
| Language             | English narration with tested preset voices                   | Additional languages and phonemizers                |
| Input                | EPUB, UTF-8 TXT, pasted text                                  | Text-native PDF, DOCX, scanned PDF, MOBI            |
| Speech               | One pinned Kokoro model family; WebGPU and WASM CPU paths     | Pocket TTS, cloning, other models                   |
| Text preparation     | Deterministic cleanup, chapter review, editable speech text   | LLM-assisted cleanup and casting                    |
| Storage              | Local projects, sources, segment takes, jobs, exports         | Cross-device synchronization                        |
| Output               | Complete MP3; chapter WAV and MP3; project backup             | M4B with chapters and cover art                     |
| Backend              | None at runtime; only static asset/model downloads            | Optional explicit connections to external providers |
| Existing application | Preserve native/server behavior                               | Consolidate shared UI once the browser path works   |

V1 is complete only when **M00–M10 and every V1 release gate pass**. M11 and M12 are separate expansion milestones. Do not defer essential recovery, real inference, or full-book export into the expansion backlog.

Planning ranges for one experienced developer: 3–7 days for an end-to-end prototype, 3–5 weeks total for a useful V1, and 6–10 weeks total for basic PDF and reliable M4B support. These are estimates, not test results or delivery guarantees.

## 2. How the implementing agent must work

- [x] Read the repository's `AGENTS.md` and any more specific instructions before editing.
- [x] Find the repository root from the current workspace; do not assume the original chat's absolute path still exists.
- [x] Read this entire guide once, then identify the first unfinished milestone.
- [x] Inspect `git status --short --branch`; preserve unrelated changes and user files.
- [x] Keep a progress record at `review-notes/browser-audiobook-progress.md`. Copy this guide into `review-notes/` if a repository-local checklist is useful.
- [x] Implement one vertical slice at a time. A working import-to-audio path precedes elaborate settings screens.
- [x] Make routine implementation decisions using the defaults below. Record a short reason when a dependency limitation requires a change.
- [x] Do not mark a task done because a file exists, a mocked test passes, or a screenshot looks plausible. Use the specified gate.
- [x] After each milestone, record files changed, exact commands run, outcomes, remaining risks, and the next concrete task.
- [x] Continue through the next milestone while work is possible. A progress report alone is not completion.
- [x] If an environment restriction blocks a hardware or browser check, record it as **blocked/unverified**, continue independent work, and leave the release gate open.
- [x] Finish with a reproducible static build, an operator-facing README, verification evidence, and an honest list of limitations. Publishing a live site is not required by this guide.

Do not run Graphify. The current repository explicitly treats it as optional and requires a separate user request.

### Checkpoint format

Use this small record after every milestone or interruption:

```text
Milestone:
Status: not started | in progress | passed | blocked
Files changed:
Commands and results:
Real inference/browser checks performed:
Known limitation or blocker:
Next exact action:
```

Keep work resumable from this file without depending on chat history.

## 3. Facts established during the assessment

The repository inspected was `https://github.com/lukaszliniewicz/Pandrator`, commit `b7d23ae3` on `main`, on 2026-09-25 UTC. If working from a different revision, verify the paths and assumptions below instead of resetting the user's checkout.

| Finding                                        | Evidence and implication                                                                                                                                                                                        |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The current frontend is already static-capable | `web/svelte.config.js` uses `@sveltejs/adapter-static`; `web/src/routes/+layout.ts` disables SSR                                                                                                                |
| The existing UI requires a server              | `web/src/routes/+layout.svelte` initializes `appState`; the domain client calls `/api/v1`; the inspected OpenAPI file has 230 paths                                                                             |
| EPUB cleanup contains a portable core          | All eight files in `pandrator/logic/source_cleaning/deterministic/` use standard-library Python and internal relative imports                                                                                   |
| Literal Python reuse was demonstrated          | Those eight files, 3,390 lines, were copied unchanged into an isolated package and run in Pyodide 314.0.7 under Node-hosted WASM                                                                                |
| The limited proof passed                       | A synthetic EPUB with two chapters and 80 paragraphs produced identical cleaned text in native Python and WASM; its output SHA-256 was `3e4c3e31db376aa1117363b21b828d26a40c29b4d1f5c9b10709cc5e55b97cdc`       |
| The proof is deliberately narrow               | It did not measure browser inference, GPU support, production book coverage, persistence, or export. Recreate an executable parity test; do not treat this hash as a fixture without the original fixture bytes |
| Existing Python import boundaries need care    | `source_cleaning/__init__.py` eagerly imports agent, indexing, and pipeline code; importing the package normally is not the isolated test above                                                                 |
| Text preprocessing is not fully portable yet   | `text_preprocessor.py` uses a process-pool fallback for long inputs; `sentence_segmenter.py` imports native ONNX Runtime and uses locks                                                                         |
| Useful audio architecture already exists       | `pandrator/web/audio_assembly.py` represents selected takes and chapter timing and implements bounded-memory assembly, but calls native processing tools                                                        |

The prior experiment was temporary. Add reproducible tests and build scripts to the repository; do not depend on temporary npm installations or files from the assessment.

## 4. Fixed architecture

Create a sibling application at **`web-browser/`**, using Svelte 5, TypeScript, and Vite. It is a static single-page application with its own build output and tests. It does not replace `web/` in the first release.

Use a single entry URL with project selection in application state or a query parameter. This avoids requiring server route rewrites for the first release. Preserve a configurable asset base path for hosting below a subdirectory.

Reuse presentational Svelte components and established interaction patterns where they are independent of the existing server. Reuse the Python algorithms through a generated portable package. Do not reproduce the Flask API in a service worker or recreate all 230 API paths.

```mermaid
flowchart TD
    UI["Svelte audiobook UI"] --> Runtime["Browser coordinator"]
    Runtime <--> Text["Pyodide text worker"]
    Runtime <--> TTS["Kokoro inference worker"]
    Runtime <--> Export["Streaming export worker"]
    Runtime --> DB["IndexedDB project records"]
    Runtime <--> Files["OPFS sources and takes"]
    Files <--> Export
```

The coordinator owns metadata publication and scheduling. Workers perform expensive processing and return results. File I/O helpers or the export worker can write OPFS bytes, but only the coordinator publishes completed job/take/export records. The service worker caches static assets and supports offline startup; it is not the generation scheduler.

### Suggested file layout

All paths in this block are **new files/directories to create**, unless they already exist by the time implementation begins.

```text
web-browser/
  package.json
  package-lock.json
  index.html
  vite.config.ts
  tsconfig.json
  README.md
  src/
    main.ts
    App.svelte
    lib/
      contracts.ts
      runtime/BrowserRuntime.ts
      runtime/capabilities.ts
      runtime/worker-client.ts
      jobs/scheduler.ts
      jobs/signatures.ts
      storage/db.ts
      storage/files.ts
      storage/recovery.ts
      storage/project-backup.ts
      text/import.ts
      audio/pcm.ts
      audio/preview.ts
      audio/export.ts
      assets/manifest.ts
      components/
    workers/text.worker.ts
    workers/tts.worker.ts
    workers/export.worker.ts
    service-worker.ts
  scripts/pack-python.mjs
  scripts/stage-runtime-assets.mjs
  scripts/serve-static.mjs
  tests/unit/
  tests/wasm/
  tests/integration/
  tests/e2e/
  tests/fixtures/
  public/                     # small checked-in assets and generated asset staging
  dist/                       # generated, ignored
pandrator/browser_core/       # new portable glue and extracted shared text helpers
review-notes/browser-audiobook-progress.md
review-notes/browser-audiobook-verification.md
```

Keep files smaller than the responsibilities above where practical. The layout is a guide to ownership, not a requirement to create empty placeholders.

### Existing source map

| Existing path                                    | What to do with it                                                                       |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| `pandrator/logic/source_cleaning/deterministic/` | Package the eight Python files unchanged under an isolated browser namespace             |
| `pandrator/logic/source_cleaning/models.py`      | Reuse portable structures where helpful; avoid importing the eager parent package        |
| `pandrator/logic/text_preprocessor.py`           | Extract required deterministic helpers and preserve their behavior with parity tests     |
| `pandrator/logic/audiobook_chunking.py`          | Preserve the Kokoro chunk policy; separate its import of the large TTS handler           |
| `pandrator/logic/sentence_segmenter.py`          | Treat native ONNX segmentation as unavailable in V1; provide a tested deterministic path |
| `pandrator/web/audio_assembly.py`                | Reuse plan/timing concepts; replace native execution and filesystem assumptions          |
| `pandrator/web/workflow_output_assembly.py`      | Reference for selected takes, chapter ordering, and metadata behavior                    |
| `web/src/lib/AudioPlayer.svelte`                 | Candidate for reuse; inspect imports and adapt only what the static application needs    |
| `web/src/lib/TextDiff.svelte`                    | Candidate for source-versus-speech review                                                |
| `web/src/lib/generation-virtual-window.ts`       | Candidate for efficient large segment lists                                              |
| `web/src/lib/modal-focus.ts`                     | Candidate for keyboard/focus behavior                                                    |
| `tests/test_source_cleaning.py`                  | Source of behavior expectations and book-structure fixtures                              |
| `tests/test_text_preprocessor.py`                | Reference for segmentation and normalization regressions                                 |
| `tests/test_audiobook_chunking.py`               | Reference for chunk budgets                                                              |

Do not import the existing root layout, `app-state.svelte.ts`, Manager UI, credential UI, or domain API into the browser shell. They carry server assumptions. If a reusable component imports them, extract the small presentational portion or create a focused browser component. Record provenance when copying UI code; keep algorithm implementations shared or generated from a single source.

### Dependency decisions

| Responsibility    | Baseline choice                                                                                                   |
| ----------------- | ----------------------------------------------------------------------------------------------------------------- |
| UI/build          | Svelte 5 + Vite + TypeScript; start from compatible versions in `web/package-lock.json`                           |
| Python            | Pyodide; 314.0.7 passed the isolated assessment, but validate the complete chosen core against the pinned version |
| Inference         | `kokoro-js`, its compatible Transformers.js/ONNX Runtime Web dependencies                                         |
| Model             | `onnx-community/Kokoro-82M-v1.0-ONNX`, pinned to an immutable model revision                                      |
| First voice       | `af_heart`, speed 1.0; verify it exists in the pinned voice catalogue                                             |
| Execution choices | Validate WebGPU FP32 and WASM Q8 as initial candidates; make fallback explicit and test it                        |
| Metadata          | IndexedDB with a small typed wrapper, such as `idb`                                                               |
| Large files       | OPFS; user-selected save destination when supported                                                               |
| MP3               | Mediabunny + `@mediabunny/mp3-encoder`, loaded on export                                                          |
| WAV               | A small PCM16 WAV writer with size and sample-count checks                                                        |
| Tests             | Vitest for TypeScript logic, Playwright for the actual static build, native-Python/Pyodide parity tests           |

Resolve compatible package releases, inspect their documentation, install them, and commit the lockfile. The list above is not a promise that arbitrary latest versions work together. Pin runtime assets and model revisions as well as npm dependencies. Do not run `pip install pandrator` in Pyodide or load the complete native requirements set.

## 5. Data and execution contracts

Implement these contracts before connecting a complex UI. Additional fields are fine; the invariants are mandatory.

### Persistent records

| Record         | Minimum fields and invariant                                                                                                                                                             |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Project        | Stable ID, schema version, title, language, source reference/hash, active text revision, timestamps                                                                                      |
| Source         | Original filename, media type, byte size, SHA-256, OPFS path; immutable bytes                                                                                                            |
| Chapter        | Stable ID, project/revision ID, ordinal, title; order must be explicit                                                                                                                   |
| Segment        | Stable ID, chapter ID, ordinal, source text, speech text, text revision, `boundaryAfter` (`none`, `paragraph`, or `chapter`), pronunciation/settings snapshot, current request signature |
| Take           | Unique ID, segment ID, request signature, actual model/runtime/backend/precision, voice, sample rate, sample count, channel count, file size/hash, OPFS path, creation time              |
| Take selection | Segment ID and selected take ID; a failed regeneration cannot erase a good selection                                                                                                     |
| Job            | ID, project ID, run token, immutable desired settings, ordered work manifest, state, progress, last error, timestamps                                                                    |
| Export         | ID, selected-take manifest/hash, encoding settings, expected and actual duration, file size/hash/path, completion state                                                                  |

Store source text and speech text separately. Cleaning, pronunciation changes, and user edits must not destroy the original import.

Use stable segment IDs, not array indices. An edit to one segment must not renumber all later identities. A split or merge creates new segment IDs with links to their source segments; older takes remain attributable to their original text.

### Generation signature

Hash a canonical serialization of the **desired synthesis request**: exact speech text, language, model ID and immutable revision, voice, speed, supported style options, pronunciation revision, preparation-core version, and desired quality policy.

- Do not hash an unsorted object serialization.
- Distinguish missing values from meaningful explicit values using one normalization function.
- Store the actual execution backend, precision, and runtime version separately on each take.
- If quality is set to `auto`, switching from an approved WebGPU path to an approved WASM path can preserve accepted completed takes; the new take records its actual execution settings.
- If the user explicitly fixes a quality/precision setting, include it in the desired signature and honor it. Do not silently change it.
- Editing text, voice, or other desired synthesis settings invalidates a mismatching take for automatic reuse. It does not delete that take.
- Deliberately selecting an older take with a mismatching signature must be a visible user action, not an automatic resume shortcut.

### Worker messages

Every request and response must carry `requestId`, `projectId`, `runToken`, and the relevant revision or signature. Requests resolve once, reject once, or are canceled once.

For generated audio return a transferable PCM buffer plus `sampleRate`, `channels`, and `sampleCount`. Do not base64-encode audio. Validate that samples are finite, duration is positive, and the buffer shape matches its metadata. Transfer ownership deliberately; an ArrayBuffer becomes detached on the sending side after transfer.

A late message from a canceled/replaced run must never update progress, overwrite a take selection, or mark a new job complete. Test this explicitly.

### Atomic take completion

OPFS and IndexedDB do not share a transaction. Implement a recoverable two-step commit:

1. Reserve a unique immutable take path under the project; mark the operation as writing.
2. Write and close the complete WAV/PCM file. Record its actual size, sample count, and hash.
3. Recheck the run token and desired signature.
4. In one IndexedDB transaction, publish the completed take, update the intended selection if still valid, and mark that segment's job item complete.
5. On startup, reconcile unfinished writes, unreferenced files, and records referencing missing files.

The file becomes a valid take only at step 4. A crash before that point must not create a selected partial recording. Avoid relying on an OPFS rename operation for correctness.

Hash large files incrementally from bounded reads. Do not call `arrayBuffer()` on a whole audiobook merely to calculate its checksum. For an export whose writer seeks back to patch headers, hash the final closed file in a sequential streaming pass; hashing emitted chunks in arrival order would describe the writes rather than the final file.

### Scheduling and ownership

Use one generation job at a time per origin in V1. Use Web Locks to prevent two tabs from generating the same project or simultaneously allocating competing inference engines. Keep lock acquisition order consistent and hold the lock for the full asynchronous operation.

Use BroadcastChannel to refresh the second tab's read-only progress. Do not use localStorage flags as a lock. After a crash/reload, acquire the real lock before changing an old `running` record to `interrupted` or offering Resume; another live tab may still own the job.

States: `queued`, `running`, `pausing`, `paused`, `interrupted`, `completed`, `failed`, `canceled`.

Pause stops scheduling new segments and allows the current segment to finish and commit. Cancel stops scheduling and preserves completed takes. If inference cannot be interrupted safely, terminate and recreate the inference worker, discard uncommitted output, and invalidate its run token.

## 6. Ordered implementation checklist

### M00 — Establish the baseline

- [x] M00.1 Record the actual commit, local changes, available Node/Python versions, and supported browser versions in the progress file.
- [x] M00.2 Read the source-map files relevant to import, text preparation, audio assembly, and UI initialization. (mapping recorded in `review-notes/browser-audiobook-progress.md` under "M00.2 — source-map reading")
- [x] M00.3 Confirm there are no pre-existing `web-browser/` changes to overwrite. Adapt the plan if that application already exists.
- [x] M00.4 Record the fixed V1 scope and create the progress and verification files.
- [ ] M00.5 Identify a desktop with real WebGPU available for the hardware gate. A headless software adapter is not evidence of hardware performance.

**Gate:** Another agent can identify the current revision, target scope, untouched user changes, and next task from the progress file.

### M01 — Create a genuinely static shell

- [x] M01.1 Create the small Svelte/Vite application, its own npm lockfile, and its own output directory. Do not point its build at `pandrator/web/static`.
- [x] M01.2 Add the initial workflow: Import → Review → Voice → Generate → Listen → Export.
- [x] M01.3 Use a single static entry URL; keep project navigation reloadable without a Flask route.
- [x] M01.4 Add a capability check for secure context, workers, IndexedDB, OPFS, Web Locks, WebAssembly, and optional WebGPU. Report a usable explanation when a required capability is missing.
- [x] M01.5 Create `dev`, `check`, `lint`, `build`, and `preview:static` npm scripts. Pin dependencies rather than relying on global tools.
- [x] M01.6 Implement a development/verification static server that serves the built directory, correct MIME types, and configurable response headers. It must have no application API.
- [x] M01.7 Add a Playwright smoke test against the production build. Fail the test if the app requests `/api/`, Manager endpoints, or a local model server.
- [x] M01.8 Verify that starting the shell does not download Pyodide, inference weights, or export codecs.

**Gate:** The production build opens with all Pandrator Python/server processes stopped. Navigation and reload work. Network traffic consists only of static assets. Existing `web/` still builds when checked.

### M02 — Make Python reuse reproducible

- [x] M02.1 Write `pack-python.mjs` to copy the eight deterministic EPUB files unchanged into a generated namespace such as `pandrator_browser_core/epub/` with a minimal parent `__init__.py`.
- [x] M02.2 Include a generated manifest of original source paths, hashes, and package-core version. Fail the packaging check if copied contents drift from their source.
- [x] M02.3 Do not import `pandrator.logic.source_cleaning` through its eager `__init__.py`. The isolated package must resolve its own relative imports without bringing in Flask, LLM clients, or database code.
- [x] M02.4 Add portable entry-point glue under `pandrator/browser_core/`. Pass input bytes/settings in and return structured JSON-compatible data. No network calls or native subprocesses belong in this core.
- [x] M02.5 Lazy-load Pyodide in `text.worker.ts`. Stage the pinned interpreter, standard library, and required WASM wheels as explicit static assets.
- [x] M02.6 Copy the selected EPUB into the worker's virtual filesystem, extract it, return the result, and clean up temporary files and PyProxy references. The virtual filesystem is temporary working memory, not persistent project storage.
- [x] M02.7 Use worker-local Python paths constructed by the application. Do not interpret ZIP entry names as unrestricted filesystem destinations.
- [x] M02.8 Add three reproducible EPUB fixtures: ordinary chapters, manifest order differing from spine order, and footnotes/front matter. Include expected text and chapter boundaries.
- [x] M02.9 Run the same isolated Python entry point over the same fixture bytes in native Python and Pyodide, and compare outputs. Native comparison of untouched extraction code must be exact.
- [x] M02.10 Run the extraction in an actual browser worker as well as Node-hosted WASM. Confirm the UI stays responsive during a larger fixture import.

**Gate:** Fixture extraction is identical between native Python and WASM, ordering is correct, and the browser uses the actual packaged Python files. No JavaScript imitation substitutes for the core in this test.

### M03 — Prove real local speech and a playable file

- [x] M03.1 Implement `tts.worker.ts` with lazy imports and the pinned Kokoro model revision.
- [x] M03.2 Discover and enumerate every required asset: model file, runtime WASM/JS, tokenizer/configuration, phonemizer resources, and selected voice data. Record their exact versions/URLs/hashes in an asset manifest.
- [ ] M03.3 Generate a short English paragraph with a real preset voice on WASM CPU. Save a correctly formed WAV and listen to it. (generation + WAV save PASS via `test:tts-real` peak 0.586/rms 0.069; **human listen open — tracked with G04/M03.9**)
- [ ] M03.4 Generate the same paragraph on a real WebGPU-capable machine. Record initialization time, synthesis time, output duration, and selected adapter/backend.
- [ ] M03.5 Test the chosen precision separately for each execution backend. A small model file is not evidence that its operators work on WebGPU.
- [x] M03.6 On WebGPU initialization failure, dispose the failed session before loading the validated WASM fallback. Explain the fallback and its measured speed to the user.
- [x] M03.7 Verify raw PCM handling: correct sample rate, finite samples, correct shape, no clipping introduced by conversion, and nonzero duration. Preserve returned sample rate rather than relabeling audio.
- [x] M03.8 Connect one imported short chapter through Python cleanup, real TTS, and WAV export. Use bounded short paragraphs from the fixture for this spike; the full reviewed segmentation path is implemented in M05. Keep this slice simple until it passes.
- [ ] M03.9 Listen to narration with punctuation, dialogue, abbreviations, and numbers. Record audible defects and known limitations.

**Gate:** One EPUB chapter becomes intelligible downloadable speech using real inference and no processing server. Both execution paths have evidence; hardware checks unavailable in the current environment remain open.

### M04 — Implement persistent projects and recovery

- [x] M04.1 Implement the records and invariants in section 5, including IndexedDB schema migrations.
- [x] M04.2 Store original sources and completed takes in OPFS. Use small IndexedDB records for metadata and selections.
- [x] M04.3 Implement write/close/validate/publish completion. Add interruption tests at each boundary between file writes and metadata commits.
- [x] M04.4 Implement startup reconciliation without deleting valid previous takes or treating another tab's active job as crashed.
- [x] M04.5 Query storage usage/quota, request persistent storage where supported, and handle refusal normally. Never promise that this protects against explicit site-data deletion.
- [x] M04.6 On storage exhaustion, pause work, keep all completed takes, and show required versus available space. Do not loop retries against a full disk.
- [x] M04.7 Implement project deletion as an explicit project action and ensure it does not remove another project's files or shared model assets.
- [x] M04.8 Implement a versioned project backup/import format containing source, edited text, settings, selections, take metadata, and audio files. Model weights need not be included; keep their immutable references.
- [x] M04.9 Stream large backup files. Validate versions, checksums, references, and archive limits before publishing an imported project.
- [x] M04.10 Add a recovery test that exports a project, clears its local state in a test profile, and restores it with the same take selections and audio hashes.

**Gate:** Reload preserves a project. Interrupted writes never appear as good recordings. A backup round trip recovers usable work. No whole-book audio is stored in localStorage or JSON strings.

### M05 — Complete import, review, and segmentation

- [x] M05.1 Support pasted text, UTF-8 TXT with optional BOM, and EPUB. Reject unsupported encodings/formats clearly instead of creating an empty project.
- [x] M05.2 Set and document initial input budgets: TXT up to 10 MiB; EPUB up to 64 MiB compressed, 256 MiB expanded, 10,000 archive entries, and 32 MiB for an individual expanded entry. Enforce before allocating large buffers; report the exceeded limit without silently dropping content.
- [x] M05.3 Keep a source hash and immutable source file. Save cleaned text as a separate revision.
- [x] M05.4 Show extracted chapter titles and order. Allow title edits, manual chapter boundaries, and correction of text before generation.
- [x] M05.5 Extract required pure text helpers from the native preprocessor. Where a helper is moved, keep the native entry point delegating to shared behavior and run its focused regression tests.
- [x] M05.6 Keep NeMo and native `wtpsplit-lite`/ONNX segmentation out of V1. Route to a deterministic sentence splitter; do not pretend a missing ML step ran.
- [x] M05.7 Run text work sequentially inside the Python worker or schedule bounded worker tasks. Remove the `ProcessPoolExecutor` assumption from the browser path.
- [x] M05.8 Preserve paragraphs, chapters, and sentence punctuation. Start from Pandrator's Kokoro character-budget policy, then validate actual model token/phoneme limits. A character count alone is not a model safety guarantee.
- [x] M05.9 Handle a single overlong sentence by splitting at safe punctuation/word boundaries. Preserve every word and present the resulting boundaries for review.
- [x] M05.10 Add a simple literal pronunciation-replacement list. Apply it only to speech text; document whether matching is case-sensitive and preserve the rule order.
- [x] M05.11 Store stable segment IDs and text revisions. An edit should invalidate only affected desired signatures unless the user explicitly resegments a larger range.
- [x] M05.12 Test a book with more than 20,000 characters so the native process-pool fallback condition cannot slip through unnoticed.
- [x] M05.13 Test quoted dialogue, initials, abbreviations, numbers, Unicode apostrophes, chapter markers, and an unusually long sentence.

**Gate:** Reviewed source text maps to ordered, editable, model-valid segments without missing/duplicated words. Native shared-helper regressions pass. An edit to one segment does not discard unrelated takes.

### M06 — Implement resumable generation

- [x] M06.1 Create an immutable job manifest from the current ordered segments and desired synthesis settings.
- [x] M06.2 Acquire the origin/project ownership locks and process one segment at a time. Do not add concurrent inference in V1.
- [x] M06.3 Before inference, look for a completed, integrity-valid take matching the desired signature. Resume skips such items.
- [x] M06.4 Persist each completed take before scheduling the next. Progress counts durable completed items, not just finished inference calls.
- [x] M06.5 Implement Pause, Resume, Cancel, and Retry failed segment with the semantics in section 5.
- [x] M06.6 Pause editing-sensitive operations at a segment boundary. Do not let an in-flight result select itself for a newer text revision.
- [x] M06.7 On worker crash/device loss, retain completed work, invalidate the old run token, dispose the old engine, and offer or use the validated fallback according to the saved quality policy.
- [x] M06.8 Retry genuinely transient failures at most twice with a bounded delay. Invalid input, unsupported operators, and quota exhaustion require a targeted fix or explicit state change, not endless retries.
- [x] M06.9 Show completed/remaining segments, generated audio duration, current chapter, download status, and a time estimate based on measured generation. Do not show a fabricated fixed speed.
- [x] M06.10 Treat screen wake lock as a best-effort convenience. Reacquire on visibility changes where supported; never use it as a persistence or background-execution guarantee.
- [x] M06.11 Test reload mid-generation, worker termination, late stale responses, a second tab, and a settings edit during a paused run.
- [x] M06.12 Force a generation failure after several real completed segments. Resume must preserve their file hashes and generate only the missing work.

**Gate:** Real interrupted work resumes without duplicated narration, lost completed takes, or stale results overwriting edits. There is at most one active inference owner.

### M07 — Make review and regeneration usable

- [x] M07.1 Provide a chapter list and a segment list that can handle thousands of rows without rendering all audio players at once.
- [x] M07.2 Play a single take through a small object URL/File reference and release unused URLs and audio resources. Do not decode the entire project for preview.
- [x] M07.3 Provide text editing, pronunciation editing, regenerate selected segment, take comparison, and explicit take selection.
- [x] M07.4 Keep the previous selected take until a replacement is successfully committed. A failed regeneration leaves the old take usable.
- [x] M07.5 Show when selected audio represents an older text/settings revision. Require an explicit choice before exporting intentionally mismatched audio.
- [x] M07.6 Provide keyboard-accessible actions, visible focus, labeled controls, useful error text, and a plain explanation of pause/resume behavior.
- [x] M07.7 Keep implementation details in diagnostics. The ordinary workflow should say Import, Voice, Generate, Resume, and Export rather than exposing Python/ONNX internals.

**Gate:** A user can correct one bad sentence, hear two takes, choose one, reload, and retain that exact selection. Large project navigation remains responsive.

### M08 — Export full books with bounded memory

- [x] M08.1 Capture an immutable export manifest of selected takes, order, sample counts, pauses, chapters, and encoding settings. Refuse missing or invalid required takes and explain exactly which segments need attention.
- [x] M08.2 Prevent deletion of files referenced by an active export. Later edits must not mutate the captured export manifest.
- [x] M08.3 Use stored PCM16 WAV takes with known format. Read one take, or bounded blocks from a take, at a time. Normalize differing sample rates explicitly if they are ever permitted.
- [x] M08.4 Encode a complete audiobook through one continuous MP3 encoder session and a streaming output target. Do not concatenate independent MP3 or WAV file bytes.
- [x] M08.5 Lazy-load Mediabunny and the MP3 encoder. The documented extension uses a WASM build of LAME; normal WebCodecs support does not imply native MP3 encoding.
- [x] M08.6 Respect encoder backpressure. Keep a bounded queue and release AudioData, typed arrays, and temporary decoder resources promptly.
- [x] M08.7 Write each streaming output chunk at its specified byte offset. A muxer may seek back to rewrite headers; blindly appending chunks can corrupt the file.
- [x] M08.8 Prefer streaming to a user-selected destination or an OPFS export file. If using `showSaveFilePicker`, request the handle during the initiating user gesture, before long asynchronous work.
- [x] M08.9 Provide chapter WAV and MP3 export. Handle the classic WAV/RIFF size limit explicitly; refuse an oversized WAV or split it at chapter boundaries. Do not write overflowing size fields.
- [ ] M08.10 Define pause defaults once: zero extra pause within a paragraph, 300 ms at paragraph boundaries, and 1,000 ms at chapter boundaries. Apply only the strongest boundary once. Review the sound because models may already include trailing silence. (defaults implemented + unit-tested; **"review the sound" open — human step, tracked with G04**)
- [x] M08.11 Compute timeline positions from integer output sample counts, including explicit pauses; convert to milliseconds only at the display/metadata boundary.
- [x] M08.12 Publish the export only after the writer and file close successfully. On failure, keep source takes and the export manifest available for retry.
- [x] M08.13 Verify export through an independent decoder, such as native `ffprobe`/FFmpeg used in development tests. It must not be a runtime dependency of the site.
- [ ] M08.14 Compare decoded MP3 duration against the planned PCM duration with an explicit codec-delay tolerance. For WAV, sample count must match exactly. Listen across joins and chapter boundaries. (duration/WAV-sample checks PASS: integration `export.test` 10/10 + G12; **"listen across joins" open — human step, tracked with G04**)
- [x] M08.15 Export at least ten hours of synthetic source audio by streaming reusable fixtures. Measure memory separately from inference; do not allocate ten hours of samples to create the test.

**Gate:** A complete multi-hour MP3 is downloadable, decodes correctly, follows the selected takes, and is produced without whole-book PCM allocation. Chapter exports also work. A short WAV demo alone does not pass this milestone.

### M09 — Finish dynamic loading, caching, and offline behavior

- [x] M09.1 Load the text worker/Pyodide on first import, the inference engine/model on preview or Generate, and codecs on first export.
- [x] M09.2 Treat all selected-model dependencies as one versioned asset set. Cache the engine WASM, voices, tokenizer, phonemizer, and configuration as well as the main weight file.
- [x] M09.3 Choose one cache owner for each asset. Avoid duplicating the same model in both a custom OPFS cache and Transformers.js browser cache.
- [x] M09.4 Use immutable revisions and verified asset lengths/hashes. An interrupted download must not count as a complete model. Retry whole files unless the exact static host supports verified range downloads.
- [x] M09.5 Provide download progress, approximate required bytes, cancellation, and a model-cache removal action separate from project deletion.
- [x] M09.6 Cache the application shell through a service worker. Do not precache every optional model during service-worker installation.
- [x] M09.7 Make app/runtime cache upgrades versioned. Do not activate a destructive update during generation or clear project storage as part of an update.
- [x] M09.8 Test a fresh online first run, a warm-cache reload, and a reload with all network access disabled. Only show Offline ready after the necessary assets are present and the offline path has been validated.
- [x] M09.9 Test the static build below a non-root URL path. Worker URLs, Python package URLs, model paths, and the service-worker scope must remain correct.
- [x] M09.10 Document required host behavior: HTTPS, correct JS/WASM MIME types, and asset CORS where needed. Enable threaded WASM only on a host with working cross-origin isolation; keep a tested single-thread fallback.
- [x] M09.11 If using cross-origin isolation, verify COOP/COEP and every model/CDN response together. Do not disable browser security to make a download work.

**Gate:** After downloading the selected capability once, a reloaded offline app can import a new supported local book, resume a saved project, synthesize speech, and export audio. A model-cache hit alone is insufficient.

### M10 — Qualify and deliver V1

- [x] M10.1 Run the release-gate matrix in section 7 against a production static build. (gate battery 2026-09-26, delivery report §8)
- [x] M10.2 Run a sustained real-inference test of at least 60 minutes of generated audio on a recorded desktop device. Record the voice, model revision, browser, backend, elapsed time, and memory observations. (8,627.4 s audio; voice af_heart, Kokoro-82M rev 1939ad2a, Chromium 149 headless, wasm/q8, heap 10→45 MiB; `review-notes/soak/realbook-20260925T161541134Z.json` wall60 + `realbook-20260926T091443538Z.json`)
- [x] M10.3 Complete one representative real or public-domain EPUB of at least two hours of resulting audio through import, review, generation, and MP3 export. Inspect chapter starts/ends, difficult text, and the final paragraph. (Dr. Jekyll & Hyde, 910/910 segments, book MP3 139,779,072 B; 10 chapter MP3s distinct md5, byte sum ratio 1.000; final paragraph segment 910 take ready; two clip-overshoot paragraphs normalized by the fix — mechanical inspection, human listening not performed)
- [x] M10.4 Complete the separate ten-hour synthetic export test. Clearly distinguish synthetic export coverage from real inference coverage. (G13, 10.05 h → 289 MB MP3 at 51.1× realtime, delivery report §8; distinct from G14 real inference)
- [x] M10.5 Establish an explicit memory budget for the reference machine before the soak. Track JS heap and available process/GPU metrics; JS heap alone cannot prove WASM/GPU memory is released. Repeated generation/export cycles must not show continuing unbounded growth. (budget 512 MiB heap / 4,096 MiB browser RSS recorded in every soak report; heap 10 MiB steady over 15.9 h, 45 MiB at completion, +57 MiB over G13; WASM/GPU blind spot recorded per M10.5 note)
- [ ] M10.6 Verify WebGPU operation on real hardware, forced WASM operation, offline startup, interrupted downloads, canceled save dialogs, storage-full behavior, multi-tab ownership, and reload recovery. (offline/multi-tab/reload covered by e2e G15/G10/G07; **WebGPU on real hardware blocked — no GPU in this container (M00.5)**)
- [x] M10.7 Run focused native regression tests for shared Python/UI code that changed. If adding root-level Python tests, follow `scripts/test_lanes.py` and the repository quality policy. (gate battery: `test_lanes check` exit 0, focused native pytest 80 passed + 2 subtests — delivery report §8)
- [x] M10.8 Ensure the original native/server app has no changed default behavior or broken asset output. Run its relevant check/build gates when its files were touched. (`web/` untouched; native gates in §8 battery)
- [x] M10.9 Write `web-browser/README.md` with exact install/build/preview steps, supported devices/formats, model download size, recovery behavior, project backups, hosting requirements, and limitations. (exists; delivery report §9)
- [x] M10.10 Include dependency/model versions and required license/attribution notices in the distributed static assets. Keep generated model binaries out of source control; document how the build stages them. (`dist/THIRD-PARTY-NOTICES.txt` + `dist/models` staged by `assets:prepare`; model binaries gitignored)
- [x] M10.11 Record measured performance without extrapolating a hardware guarantee from another project's benchmark. (G13 51.1×, G12/G12.1 decode results, real-book timings all measured on this machine)
- [x] M10.12 Remove prototype-only controls and test doubles from production entry points. Retain diagnostics that help explain failures. (delivery report §5; e2e asserts no API/model-server requests from dist)
- [x] M10.13 Produce a clean reproducible `web-browser/dist/` build and a verification report with passing, failing, and blocked gates explicitly listed. (fresh `npm ci` 2026-09-26 → check/lint/unit/build exit 0; delivery report lists passing/blocked gates explicitly)

**Gate:** All mandatory V1 rows below pass. If a row is blocked, deliver the working implementation and evidence but label the release candidate incomplete. Do not claim browser support, offline readiness, or long-book reliability that was not tested.

### M11 — V2: text-native PDF and M4B

Start after V1 passes. These features do not substitute for missing V1 requirements.

- [x] M11.1 Add PDF.js as a lazy import and read native text items and geometry page by page.
- [x] M11.2 Convert text items into a stable block structure and adapt the reusable cleanup rules. PDF.js displaying a page does not mean the extracted reading order is suitable for narration.
- [x] M11.3 Detect sparse/image-only PDFs and explain that OCR is not yet available. Do not export an apparently successful empty audiobook.
- [x] M11.4 Provide page-based review and manual corrections for headers, footers, hyphenation, columns, and chapter boundaries.
- [x] M11.5 Qualify with a simple novel, repeated running headers, a two-column sample, rotated text, and a scanned-page rejection case.
- [x] M11.6 Add AAC encoding using supported native WebCodecs or a verified WASM fallback, such as `@mediabunny/aac-encoder`.
- [x] M11.7 Implement a streaming MP4/M4B writer with title, author, cover art, and real chapter entries. Check the chosen library's actual chapter-writing support before selecting it. AAC support alone does not prove M4B chapter support.
- [x] M11.8 If chapter support is missing, isolate the required container work behind a tested muxer adapter or select a maintained implementation. Do not rename an ordinary M4A and call the task complete.
- [x] M11.9 Preserve timestamp/sample-count accuracy and bounded memory. Avoid loading an entire uncompressed book into `ffmpeg.wasm`.
- [ ] M11.10 Test the resulting file in at least two independent audiobook-capable players, including chapter navigation, seeking, cover art, and completion near the end of a multi-hour book.

**Gate:** Supported PDFs produce reviewed narration and complete audio. An M4B has verified chapter navigation and metadata in actual players. Record player names and versions.

### M12 — Expansion backlog

Choose a concrete feature before beginning this milestone. Do not attempt every item as part of V1.

- [x] M12.1 Multiple preset voices: assign voices per chapter/segment, retain exact voice settings per take, and verify export ordering.
- [ ] M12.2 Additional languages: validate model voices, phonemization, segmentation, and pronunciation as one capability; a language label alone is insufficient.
- [ ] M12.3 Pocket TTS/cloning: evaluate the documented community browser implementations and their current support; record quality, resources, and maintenance risks.
- [ ] M12.4 Scanned PDF OCR: add a separate lazy worker/model with page-level progress, cancellation, review, and a bounded memory test.
- [ ] M12.5 Transcription/subtitle editing: add a separate inference adapter and timed-text model without changing audiobook take semantics.
- [ ] M12.6 Local LLM cleanup: make it optional, preserve original wording, present reviewable changes, and unload competing GPU models before TTS.
- [ ] M12.7 Video dubbing: scope codec, timing, and file-size support explicitly and qualify streaming media export separately.

Desktop model installers, CUDA-specific tooling, XTTS training, and guaranteed background jobs remain outside the static-only product. External provider integrations may be optional later, but must not quietly become a requirement for the local golden path.

## 7. V1 release-gate matrix

Every row is mandatory for V1 qualification. A blocked hardware check is an open gate, not a passing result.

| ID  | Scenario                | Required evidence                                                                                    |
| --- | ----------------------- | ---------------------------------------------------------------------------------------------------- |
| G01 | Production static build | Open with native servers stopped; no `/api/` or model-server requests                                |
| G02 | Python reuse            | Native/WASM fixture parity plus actual browser-worker extraction                                     |
| G03 | Input quality           | EPUB spine order, front matter/notes, TXT/BOM, long sentence, Unicode, and chapter boundaries        |
| G04 | Real speech             | Intelligible downloaded audio from actual Kokoro inference; recorded model/voice/runtime             |
| G05 | GPU and CPU             | Real hardware WebGPU run and a forced WASM run; effective backend recorded                           |
| G06 | Asset lifecycle         | Cold download, canceled download, corrupted/incomplete asset recovery, warm cache                    |
| G07 | Pause and reload        | Completed take hashes remain unchanged; missing items resume in order                                |
| G08 | Regeneration            | One edited passage changes; other selections persist; previous take survives failure                 |
| G09 | Stale responses         | Canceled/old-revision results cannot change current selection or job progress                        |
| G10 | Multi-tab ownership     | Only one inference owner; second tab can observe and cannot race a resume                            |
| G11 | Storage failures        | Interrupted file/DB commit, missing file, quota exhaustion; completed work retained                  |
| G12 | Export correctness      | Independent decode, intended take order, sample/duration checks, audible joins                       |
| G13 | Export scale            | Ten-hour synthetic export with bounded working buffers and recorded memory observations              |
| G14 | Real-book scale         | At least a two-hour real book completed; at least 60 minutes of sustained real inference recorded    |
| G15 | Offline                 | Disable network, reload, import local book, synthesize, resume, export                               |
| G16 | Backup                  | Export/import restores text, settings, selections, and audio hashes                                  |
| G17 | UX                      | Large segment list, keyboard actions, download progress, clear failure/recovery states               |
| G18 | Existing app            | Relevant native and existing frontend gates pass for every shared area changed                       |
| G19 | Reproducibility         | Fresh dependency install, asset staging, and production build succeed from the recorded instructions |

For memory evidence, record both the measurement method and its blind spots. Capture before/after repeated work, not just a single idle measurement. If the measurement cannot include GPU allocation, say so and record device-loss or process-memory observations separately.

## 8. Commands and verification workflow

The scripts below are a **contract to implement in `web-browser/package.json`**. They are not present in the baseline repository. Do not report that a command passed before implementing and running it.

| Script             | Required responsibility                                                                |
| ------------------ | -------------------------------------------------------------------------------------- |
| `assets:prepare`   | Package portable Python and stage pinned runtime/model assets; validate their manifest |
| `check`            | TypeScript/Svelte checks                                                               |
| `lint`             | Focused frontend lint/format checks                                                    |
| `test:unit`        | Request signatures, state transitions, revision rules, text/timing utilities           |
| `test:wasm`        | Actual portable-core execution/parity in Pyodide; include fixture hashes               |
| `test:integration` | Storage commit/recovery, selected takes, cancellation, and worker protocol             |
| `build`            | Reproducible static production assets with validated runtime paths                     |
| `preview:static`   | Serve only the built files, with documented headers                                    |
| `test:e2e`         | Production-build browser workflow, including no-backend network assertions             |
| `test:tts-real`    | Real model smoke tests; never silently substitute mock audio                           |
| `test:soak`        | Explicitly requested long inference/export tests with saved measurements               |

After setup, the usual sequence is:

```bash
# Run from the repository root. Each command must succeed before the next.
npm --prefix web-browser ci
npm --prefix web-browser run assets:prepare
npm --prefix web-browser run check
npm --prefix web-browser run lint
npm --prefix web-browser run test:unit
npm --prefix web-browser run test:wasm
npm --prefix web-browser run test:integration
npm --prefix web-browser run build
npm --prefix web-browser run test:e2e
```

Run real inference and soak checks separately on the recorded machine:

```bash
npm --prefix web-browser run test:tts-real
npm --prefix web-browser run test:soak
```

Small deterministic fixtures and fake inference are useful for scheduler/error tests. Keep them separate from real-inference checks. Browser tests must use their own profile and the new static server; do not reuse the current `web/playwright.config.ts` server fixture, which launches a Python backend.

For native shared-code edits, use the repository's locked environment and focused tests from its quality policy. Run Svelte check and build sequentially when they share generated metadata. Do not broaden testing indefinitely after the relevant gates have passed.

## 9. Failure recipes

| Failure                                     | Required next action                                                                                                                                       |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Import loads LLM/Flask/database modules     | Inspect the import graph; package the deterministic files under a clean parent namespace; do not install the whole backend to silence the error            |
| Long book triggers multiprocessing          | Route browser preprocessing to the portable sequential path in its worker; add the long-input regression                                                   |
| Kokoro requests unexpected CDN assets       | Identify the exact dependency URL, pin/stage it, and configure the library asset path or make a narrow documented adapter patch; retest offline            |
| WebGPU exists but inference fails           | Capture the operator/precision error, dispose the failed engine, and test the known WASM path; capability presence alone is insufficient                   |
| GPU memory grows across repeated calls      | Verify tensor/session/worker cleanup, release transferred buffers, and measure again; if necessary recycle the inference worker at safe segment boundaries |
| Generation repeats after reload             | Check whether take metadata was committed and whether the desired signature changed; repair idempotent scheduling before improving the UI                  |
| Old audio overwrites an edit                | Enforce run-token and revision/signature checks both when receiving and when committing output                                                             |
| Quota error                                 | Stop writes and scheduling, preserve completed work, offer backup/removal of explicitly selected data, then retry only after capacity changes              |
| Export crashes on a large book              | Find whole-book arrays, Blob assembly from every sample, unbounded encoder queues, or an in-memory output target; replace with streaming and backpressure  |
| MP3/WAV file has broken joins               | Check sample rate, channel layout, pause accounting, continuous encoding, and container headers; never concatenate complete container files                |
| Offline reload fails despite cached weights | Audit app shell, worker/runtime, tokenizer, phonemizer, voices, and model configuration individually                                                       |
| Tests pass only with mocked audio           | Keep unit tests, but leave G04/G05/G14 open until actual inference is run                                                                                  |
| M4B plays but lacks chapters                | Verify the container's chapter representation and player behavior; file extension and AAC encoding are not chapter support                                 |
| A package API differs from this guide       | Read the installed version's types/docs, update the adapter narrowly, record the decision, and preserve the gate's observable behavior                     |

## 10. Avoid these implementation traps

- Do not replace actual local inference with `speechSynthesis`. It does not provide the required predictable model/audio-export pipeline.
- Do not put Flask, SQLAlchemy jobs, native FFmpeg subprocesses, CUDA, or the entire Python requirements file inside the Pyodide plan.
- Do not rewrite 3,390 lines of already portable EPUB logic into TypeScript merely to avoid a small packaging task.
- Do not carry native package eager imports into the browser package.
- Do not eagerly download all models, voices, OCR engines, and encoders on initial page load.
- Do not convert a long book into a single Web Audio AudioBuffer or a giant array of PCM samples.
- Do not put every source take in `ffmpeg.wasm`'s in-memory filesystem for a full-book export.
- Do not equate IndexedDB metadata success with durable completion of the corresponding OPFS file.
- Do not encode audio as base64 in job records or worker messages.
- Do not claim GPU acceleration based only on `navigator.gpu` being present.
- Do not silently skip missing segments during export.
- Do not silently use an older take for newly edited text.
- Do not erase all models or projects to solve an application-cache migration.
- Do not claim all-browser/mobile support from one desktop test.
- Do not finish at a visual mockup, a short voice preview, or a downloadable single sentence.

## 11. Delivery report template

```text
Implemented release: V1 | V2 | incomplete candidate
Repository commit / working changes:
Static build location:
Install, build, and preview commands:
Supported inputs and outputs:
Tested browser / OS / hardware:
Pinned model / voice / runtime versions:
Measured first download / load / generation performance:
Real-book test duration and result:
Ten-hour synthetic export result:
Recovery, offline, backup, and quota results:
Existing application regression results:
Failed or blocked release gates:
Known limitations:
Next milestone, if any:
```

## 12. Reference documentation

Use the pinned package's current documentation and source when implementing. These references were consulted during planning; model/library behavior must still be qualified in the chosen build.

- [Pandrator source](https://github.com/lukaszliniewicz/Pandrator)
- [Pyodide compatibility constraints](https://pyodide.org/en/stable/usage/wasm-constraints.html)
- [Pyodide package loading](https://pyodide.org/en/stable/usage/loading-packages.html)
- [Kokoro ONNX model card and weight variants](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX)
- [ONNX Runtime Web](https://onnxruntime.ai/docs/tutorials/web/)
- [Origin private file system](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API/Origin_private_file_system)
- [Browser page lifecycle](https://developer.chrome.com/docs/web-platform/page-lifecycle-api)
- [Cross-origin isolation](https://developer.mozilla.org/en-US/docs/Web/API/Window/crossOriginIsolated)
- [Mediabunny streaming output](https://mediabunny.dev/guide/writing-media-files)
- [Mediabunny formats and codecs](https://mediabunny.dev/guide/supported-formats-and-codecs)
- [Mediabunny MP3 encoder](https://mediabunny.dev/guide/extensions/mp3-encoder)
- [Mediabunny AAC encoder](https://mediabunny.dev/guide/extensions/aac-encoder)
- [ffmpeg.wasm FAQ and limits](https://ffmpegwasm.netlify.app/docs/faq/)
- [Pocket TTS and community browser implementations](https://github.com/kyutai-labs/pocket-tts)

The execution order is M00 → M10 for the first usable release. Each gate proves a user-visible capability or a failure mode that can lose hours of work. Keep the checklist open until that evidence exists.

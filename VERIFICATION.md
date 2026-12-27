# Verification report — Pandrator Browser Edition (static build)

Current maintenance verification: [MAINTENANCE.md](MAINTENANCE.md). The original
release qualification below is historical; its listening gates remain open.

Status of the V1 release gates from `static-pandrator.md` §7 (G01–G19) and the
M10 qualification checklist, with the exact commands and artifacts behind each
claim. Pass/fail/blocked is listed explicitly; nothing is upgraded to "pass"
without a recorded artifact.

Report written against: branch `main`, working tree of the
2026-09-26 audit iteration — post-fix `dist/` (pcm normalization fix,
§7.3), fresh `npm ci` + full §8 re-run. Running log:
`review-notes/browser-audiobook-progress.md`.

---

Hardware follow-up on 2026-09-26: **G05 now passes** on Windows Edge / RTX 3070.
See [WEBGPU-VERIFICATION.md](WEBGPU-VERIFICATION.md) for focused checks and
limits. The original full-suite and soak results below remain historical.

## 1. Original qualification environment

| Item               | Value                                                                                                                                  |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| Host               | 2-core ARM Linux, 11.65 GiB RAM (`free -m`, `nproc`) — the reference machine for the memory budget                                     |
| OS tooling         | Node 24 (`node -v` → v24.21.0 in section-8 logs), npm 11                                                                               |
| Browser under test | Playwright Chromium 1.61.1, headless, production `dist/` via `scripts/serve-static.mjs --cross-origin-isolated`                        |
| GPU                | none on the original ARM host; subsequent Windows RTX 3070 hardware verification passes G05                                            |
| Model              | Kokoro-82M ONNX, pinned `hexgrad/Kokoro-82M-v1.1-zh` revision `1939ad2a8e416c0acfeecc08a694d14ef25f2231`, staged with SHA-256 manifest |
| Default voice      | `af_heart`, speed 1.0, quality `auto` → WASM q8 fallback on this host                                                                  |
| Server             | API-less static server only (`serve-static.mjs`); native Flask app not started for any web test                                        |

## 2. Command sequence (M10.1, M10.13)

Executed in one sequence, every stage exit 0 — cold `npm ci` → gates →
build (log `review-notes/soak/battery-20260926.log`), then lint, e2e,
and real-TTS re-run after the G15 warm fix (§7.5; log
`review-notes/soak/e2e-final-20260926.log`):

| Command                    | Result                                                                                                                                                                                                                                                                                                              |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm ci`                   | ok — cold install from the pinned lockfile (2026-09-26 09:27 UTC)                                                                                                                                                                                                                                                   |
| `npm run assets:prepare`   | ok — python pack + runtime asset staging from pinned manifests                                                                                                                                                                                                                                                      |
| `npm run check`            | 0 errors, 0 warnings                                                                                                                                                                                                                                                                                                |
| `npm run lint`             | clean (eslint + prettier; re-run clean after the §7.5 test edit)                                                                                                                                                                                                                                                    |
| `npm run test:unit`        | 108 passed (17 files, incl. new `subtitles.test.ts` 3/3)                                                                                                                                                                                                                                                            |
| `npm run test:wasm`        | 20 passed (2 files)                                                                                                                                                                                                                                                                                                 |
| `npm run test:integration` | 85 passed, 1 skipped (env-gated export soak; +2 SRT subtitle tests)                                                                                                                                                                                                                                                 |
| `npm run build`            | ok — `dist/` 453.7 MiB, precache manifest 7 shell assets                                                                                                                                                                                                                                                            |
| `npx playwright test`      | **26/26 passed, 29.3 min** (iteration-4 full re-run incl. the UTF-16 TXT e2e; prior runs 25/25 at 29.1/29.2 min), incl. G15 offline journey 8.2 min (`e2e-iter4-20260926.log`, `e2e-final-20260926.log`, `e2e-iter3-20260926.log`); iteration-5 targeted `import.spec.ts` **15/15** incl. the new ODT contract test |
| `npm run test:tts-real`    | PASS — backend=wasm, 26.225 s, peak 0.5863, rms 0.0691, engine 5,227 ms, synthesis 150,595 ms (fresh 2026-09-26, `TTS_EXPECT_BACKEND=wasm`)                                                                                                                                                                         |

Focused native regression (M10.7, G18, shared Python): `pytest
test_browser_text_pipeline test_web_dispatch test_audiobook_chunking`
→ 87 passed + 2 subtests (fresh 2026-09-26, incl. UTF-16/32-BOM TXT + UTF-16 markup/FB2 + 3 new ODT tests).

## 3. Gate matrix

| Gate                        | Requirement                                                                              | Status                                     | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| G01 Production static build | open with native servers stopped; no `/api/` or model-server requests                    | **PASS**                                   | `shell.spec.ts` “shell loads with static assets only” + “static server has no application API” (server answers 404 for `/api`); all e2e run with no Flask process; `subpath.spec.ts` additionally fails the test on any ≥400 response and shell loads without backend                                                                                                                                                                                                                                 |
| G02 Python reuse            | native/WASM fixture parity + browser-worker extraction                                   | **PASS**                                   | `test:wasm` 20/20 (byte-exact extraction parity for untouched files, changed-output range assertions for `chunk_text`, fixture hashes) + `test:unit` 108/108 + browser-worker extraction exercised by every e2e import (incl. 44,712-char fixture, real Gutenberg EPUBs)                                                                                                                                                                                                                              |
| G03 Input quality           | spine order, front matter/notes, TXT/BOM, long sentence, Unicode, chapter boundaries     | **PASS**                                   | unit fixtures (`footnotes-frontmatter`, `spine`, `unicode`, `txt`, `chunking`, `boundaries`) + `import.spec.ts` 15/15 (markup contract now 5/5 incl. ODT; UTF-16 BOM TXT → Review) + native focused pytest **87 passed + 2 subtests** (fresh 2026-09-26; TXT accepts UTF-8 ±BOM and BOM-marked UTF-16/32; ODT `text:h`/Heading-style chapters, counted spaces, link flattening)                                                                                                                       |
| G04 Real speech             | intelligible downloaded audio from actual Kokoro inference; model/voice/runtime recorded | **OPEN (human listen) / PASS (automated)** | `npm run test:tts-real` → PASS: backend=wasm, 26.225 s audio, peak 0.5863, rms 0.0691, engine init 5,287 ms, model revision + runtime recorded in report JSON; real-book run adds full take metadata. **Intelligibility is an ear judgment — no human listen recorded → gate held open (§7 rule).**                                                                                                                                                                                                   |
| G05 GPU and CPU             | real hardware WebGPU run **and** forced WASM run                                         | **PASS**                                   | Windows Edge 154 / RTX 3070: real FP32 synthesis, 2,088 GPU compute dispatches, 650 queue submissions; forced Q8 WASM with zero GPU calls. UI recovery from failed FP32 initialization also passed. See [hardware verification](WEBGPU-VERIFICATION.md) and its JSON evidence.                                                                                                                                                                                                                        |
| G06 Asset lifecycle         | cold download, canceled download, corrupted asset recovery, warm cache                   | **PASS**                                   | `offline.spec.ts`: “M09.5: cancel stops an in-flight download and a retry succeeds” (2.8 min), “G06: corrupted cached asset fails verification, model-cache removal recovers” (5.2 min), G15 warm phase                                                                                                                                                                                                                                                                                               |
| G07 Pause and reload        | take hashes unchanged; missing items resume in order                                     | **PASS**                                   | `recovery.test.ts` + `takes-lifecycle.test.ts` (hash stability, resume ordering), G15 offline resume, real-book driver auto-resume incidents recorded during the M10.2 run                                                                                                                                                                                                                                                                                                                            |
| G08 Regeneration            | one edited passage changes; selections persist; previous take survives failure           | **PASS**                                   | `generation.test.ts` + `takes-lifecycle.test.ts` (edit invalidates only affected signatures; failed generation keeps previous take)                                                                                                                                                                                                                                                                                                                                                                   |
| G09 Stale responses         | canceled/old-revision results cannot change selection or job progress                    | **PASS**                                   | `takes-commit.test.ts` (single-transaction publish), `generation.test.ts` run-token guards, cancellation e2e in M09.5                                                                                                                                                                                                                                                                                                                                                                                 |
| G10 Multi-tab ownership     | one inference owner; second tab observes, cannot race a resume                           | **PASS**                                   | `multitab.spec.ts` G10 (2.3 min): second tab reads durable `State: running`, `Start` refused with `already running for this project`, owner completes, second tab observes `completed`                                                                                                                                                                                                                                                                                                                |
| G11 Storage failures        | interrupted commit, missing file, quota exhaustion; completed work retained              | **PASS**                                   | `quota.test.ts`, `recovery.test.ts`, `takes-commit.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| G12 Export correctness      | independent decode, take order, sample/duration checks, audible joins                    | **PASS (structural) / PARTIAL (audible)**  | export tests decode generated WAV independently, assert order, bounds, determinism, pause spacing; SRT cue timing asserted from the same plan frames (unit 3/3 + integration 2/2, pauses excluded); real-book export files are decoded and inspected by the qualification scripts. **Nobody has listened to the files** — audible joins remain a human check                                                                                                                                          |
| G13 Export scale            | ten-hour synthetic export, bounded buffers, memory observations                          | **PASS (2026-09-25)**                      | `export-soak.test.ts` via `npm run test:soak` leg 2: 10 h PCM streamed to MP3 in 638,571 ms, bounded buffers; two more measured runs 708 s (51.1×, heap +57 MB) and 681 s (53.1×, heap +91 MB)                                                                                                                                                                                                                                                                                                        |
| G14 Real-book scale         | ≥2 h real book through the pipeline; ≥60 min sustained real inference recorded           | **PASS (completed 2026-09-26)**            | Two-hour book **completed: 910/910 segments, 8,627.4 s (2.40 h) audio, export ok:true, 0 incidents** — `review-notes/soak/realbook-20260926T091443538Z.json` (wasm/q8 af_heart, book MP3 139,779,072 B + 10 distinct-md5 chapter MP3s summing 1.000× book). ≥60 min sustained inference: wall60 `2026-09-25T17:43Z` + audio60 `23:57Z` in the 15.9 h session (`realbook-20260925T161541134Z.json`, 2,518 samples, heap steady 10 MiB ≤512 budget). Run surfaced and fixed two real defects (§7.3–7.4) |
| G15 Offline                 | network disabled: reload, import, synthesize, resume, export                             | **PASS**                                   | `offline.spec.ts` G15 full journey (8.2 min), warm→offline, all local                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| G16 Backup                  | export/import restores text, settings, selections, audio hashes                          | **PASS**                                   | `backup-roundtrip.test.ts` (streaming round trip, hash equality, version rejection) + UI in `ProjectsPanel`                                                                                                                                                                                                                                                                                                                                                                                           |
| G17 UX                      | large segment list, keyboard actions, download progress, clear failure states            | **PASS**                                   | `ux.spec.ts` (keyboard Tab/Enter + focus-visible; 50-row paging with “Show 50 more”), M09.5 download progress/cancel, error notices asserted across import/export/offline specs                                                                                                                                                                                                                                                                                                                       |
| G18 Existing app            | native and existing frontend gates pass for shared areas                                 | **PASS**                                   | native focused pytest `test_browser_text_pipeline` + `test_web_dispatch` + `test_audiobook_chunking`: **87 passed + 2 subtests**, fresh 2026-09-26 — covers every shared Python area changed by this work (ffmpeg-absent warning = recorded env deviation)                                                                                                                                                                                                                                            |
| G19 Reproducibility         | fresh install, asset staging, production build from recorded instructions                | **PASS (fresh 2026-09-26)**                | cold `npm ci` (09:27 UTC) + full §8 sequence re-run from the repository root — every stage exit 0 (§2; durable log `review-notes/soak/battery-20260926.log`), assets staged from pinned manifest, production `dist/` rebuilt                                                                                                                                                                                                                                                                          |

## 4. Performance measurements (M10.11 — measured, not extrapolated)

| Measurement                                           | Value                                                                                          | Source                         |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------ |
| Real synthesis, short paragraph (WASM q8, 2-core ARM) | 150,575 ms synthesis for 26.225 s audio ⇒ ≈5.7× slower than real time (≈0.17× realtime output) | `npm run test:tts-real` report |
| Engine (model) initialization                         | 5,287 ms cold per worker session                                                               | same                           |
| E2E production suite (25 tests / 8 specs)             | ~22–34 min wall (G15 8.2–9.1 min, G06 5.2 min, multitab 2.3–2.6 min)                           | playwright output              |
| Large EPUB import (44,712 chars)                      | extraction ~5.2 s + segmentation 63 ms (browser worker)                                        | import diagnostics in e2e      |
| Full-book generation, this host                       | ≈0.17× realtime ⇒ ~16 h for a 2.7 h audiobook                                                  | real-book run (§5)             |

No benchmark from another project is used as a hardware guarantee.

## 5. Long-form runs (M10.2–M10.5, G13, G14)

| Run                         | Command                                                      | Status                                    | Artifact                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| --------------------------- | ------------------------------------------------------------ | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Sustained inference ≥60 min | `npm run test:soak` (leg 1, `SOAK_MINUTES=60`)               | **PASS (2026-09-25)**                     | `review-notes/soak/tts-soak-20260925T162109326Z.json` — 25 runs, 655.6 s audio, median synthesis 147,239 ms (max 151,010), backend `wasm`, JS heap 10 MB first→last (growth ×1)                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 10 h synthetic export       | `EXPORT_SOAK=1 … export-soak.test.ts` (M08 evidence: ~681 s) | **PASS (2026-09-25)**                     | `npm run test:soak` leg 2 — 10 h streamed to one MP3 in **638,571 ms**, bounded buffers, `Test Files 1 passed` (also 708 s / 681 s on two other runs)                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Real book (≥2 h audio)      | `npm run test:realbook`                                      | **PASS — completed 2026-09-26 09:24 UTC** | `review-notes/soak/realbook-20260926T091443538Z.json`: **910/910 segments, 8,627.4 s (2.40 h) audio, export ok:true, 0 incidents**; book MP3 139,779,072 B + 10 chapter MP3s (all distinct md5, byte sum = 1.000× book). Evidence chain: `realbook-20260925T161541134Z.json` (15.9 h session, 2,518 samples, wall60/audio60 set, heap steady 10 MiB) → `realbook-20260926T084255281Z.json` (segments 908–910) → completion run. Import: 10 chapters / 910 segments / 139,209 chars. **Caveat:** `inference.wallSeconds` in the long session includes a SIGSTOP pause (≈5,040 s) — subtract it before quoting real-time ratios. |

**Memory budget (stated before the soak, M10.5):** reference machine
2-core ARM / 11.65 GiB RAM → steady JS heap ≤ 512 MiB, browser process-tree
RSS ≤ 4,096 MiB, driver ≤ 512 MiB. **Blind spots:** Chromium exposes no
WASM/ORT or GPU memory figure to the page; RSS covers the whole browser tree
but not driver-internal allocations. Bounded growth is judged from repeated
per-segment heap/RSS samples across the runs above, before/after export
cycles — JS heap alone is not claimed as proof of native release.

## 6. Offline, assets, and recovery behavior

- G15: full warm→offline journey e2e (import, synthesize, generate, export,
  resume) — 8.2 min, no network.
- G06: corruption detection (hash/length verification) + model-cache removal
  recovery; M09.5 cancel/retry of an in-flight download.
- Required asset set (offline footprint): 99.2 MiB model set (WASM path) +
  12.9 MiB Pyodide + 182 KiB python package + 2.4 MiB shell (README §sizes).

## 7. Defects found and fixed during qualification

1. **Subpath TTS failure (M09.9):** under `/pandrator/` the narration
   preview failed because transformers.js probes the root-relative local path
   `/models/kokoro/config.json` (404 below a prefix). Fixed by rebasing
   root-relative inputs onto the deployment base in the tts worker fetch
   resolver; root deployments unchanged. Guarded by the new
   `tests/e2e/subpath.spec.ts` (also asserts COOP/COEP isolation, worker
   scope = prefix, zero ≥400 responses, real preview with
   `backend wasm|webgpu` diagnostics).
2. **Stale durable-progress display:** the Generate-step “Durable progress”
   hint only refreshes when a run ends; the real-book driver therefore reads
   the job record from IndexedDB. No user-visible change required for V1
   (counts in the progress bar are live); noted as a UI polish item.
3. **Hard clip rejection in the TTS worker (found by G14 soak):**
   `tts.worker.ts` threw on any model output whose peak exceeded 1.0
   (observed 1.0019–1.1528 on three real paragraphs) — the last 3 segments
   of the book looped on this failure forever. Fixed in
   `src/lib/tts/pcm.ts`: `sanitizeModelAudio()` scales the whole buffer
   when `|peak|>1` (shape-preserving, never clips, records
   `normalizedFrom`); the worker stores `peakNormalized` on the take.
   Guarded by 4 new unit tests (`tests/unit/pcm.test.ts`, unit now 105/105).
4. **Real-book driver defects (scripts/run-realbook.mjs):** loop compared
   `state === 'completed'` against the DOM’s `Completed` (never exited);
   chapter Download clicked `.first()` (always re-downloaded the book).
   Fixed: case-insensitive state check; download resolved from the durable
   export record in IndexedDB kv `exports:<projectId>`. App chapter
   planning was correct — verified by 10 distinct-md5 chapter MP3s summing
   to 1.000× the book.
5. **G15 warm race (full-suite e2e, intermittent):** `warmServiceWorker`
   passed its settle check while an install was still in flight (observed
   pre-reload `{installing:true}` twice), so the reload ran uncontrolled
   and the controller wait timed out. Fixed in `tests/e2e/offline.spec.ts`:
   settle now requires `active.state === 'activated'` (not merely a
   non-null active worker), the registration is sampled up to the reload
   for diagnosis, and — if the first reload still lands uncontrolled — one
   more settle+reload is performed, which is exactly the recovery the app
   documents in its status line (“reload once to finish installing”).
   Control remains mandatory afterwards. Post-fix full suite 25/25; G15
   passed on the first reload (retry path not needed).

## 8. Blocked / unverified (release gate stays open)

- **WebGPU coverage limits:** hardware inference and forced WASM pass on
  Windows Edge / RTX 3070; other GPUs, full-book GPU endurance and human
  speech-quality judgments were not tested in the hardware follow-up.
- **Human listening (G04 intelligibility, G12 audible joins, M03.3,
  M03.9, M08.10, M08.14):** automated evidence exists (peak/rms, decode,
  duration, independent decoders) but no human listen of the real-book
  MP3/chapter files has been performed — those gates/rows are held
  open/partial, not claimed as passed.
- **Two independent players (M11.10):** automated tag/chapter agreement
  done (mutagen + hachoir); the interactive VLC + second-player matrix is
  a human run — checklist in §9.
- **Firefox / Safari:** not in the test matrix; capability report marks them
  honestly (README §browser support).

## 9. M11 expansion qualification (text-native PDF + M4B, V2)

| Item                           | Requirement                                      | Result                                    | Evidence                                                                                                                                                            |
| ------------------------------ | ------------------------------------------------ | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M11.1 PDF import               | pdf.js path, no regressions                      | **PASS**                                  | `import.spec.ts` 7/7: sample.pdf → 2 chapters, `[[Chapter]]` preserved; scanned.pdf → `ScannedPdfError`                                                             |
| M11.2 reading order            | columns, headers, ligatures, hyphens             | **PASS**                                  | `pdf-text.test.ts` (18 tests) + e2e "PDF reading order: columns split, running heads stripped, rotated rejected"; fixtures `columns.pdf`/`headers.pdf`/`sample.pdf` |
| M11.4 review shows final text  | corrections visible before generation            | **PASS** (bounded)                        | extraction runs pre-Review; extracted text is the Review text; page-annotation UI = backlog                                                                         |
| M11.5 layout variants          | single/two-column/novel/rotated/scanned          | **PASS**                                  | 5 fixture cases (fixtures regenerated, `--verify` OK); rotated >50% rejected with `RotatedPdfError` + share                                                         |
| M11.6 streaming MP4/M4B        | AAC, no ffmpeg.wasm                              | **PASS**                                  | `m4b.spec.ts` 1/1 (4.0 min); `m4b.test.ts` 13/13; single lazy chunk (mediabunny + WASM AAC)                                                                         |
| M11.7 metadata                 | title, author, cover, chapters                   | **PASS**                                  | mutagen: `©nam/©alb/©gen/©ART('Ada Narrator')`, `covr` valid PNG, chpl `[(0.0,'Alpha Station'),(24.2,'Second Light')]`                                              |
| M11.8 muxer isolation          | chapter API outside mediabunny                   | **PASS**                                  | `buildChplBox`/`findMoov`/patch helpers pure + unit-tested; ffmpeg-derived byte layout                                                                              |
| M11.9 timestamp accuracy       | timestamp/sample-count preserved, bounded memory | **PASS**                                  | WAV plan/frame exactness (G15) + AAC within one 1024-sample frame (37.59 s observed vs plan); sealed-tail-only memory path                                          |
| M11.10 two independent readers | two readers/players                              | **PASS** (automated) / **manual pending** | mutagen + hachoir agree (duration 37.589 s, chapters, tags, codec `mp4a.40.2`); interactive player checklist below                                                  |

Manual player checklist (not runnable on the qualification host — no GUI
player; perform once on a desktop and record results here):

1. Open an exported `.m4b` in **VLC**: chapters menu lists entries;
   seeking to a chapter lands on its audio; cover shows in the playlist.
2. Open the same file in a second player (Apple Books / mpv / Marvin):
   chapter navigation, artwork, and completion behavior near end of a
   multi-hour book (resume position survives reopen).

## 10. How to reproduce

```sh
cd web-browser
npm ci
npm run check && npm run lint
npm run test            # unit + wasm + integration
npm run build
npx playwright test     # 26 tests / 8 specs against dist/
npm run test:tts-real   # real inference smoke
npm run test:soak       # 60 min sustained inference + export soak
npm run test:realbook   # full public-domain book (hours)
```

Delivery-report parseability and cross-document consistency (run from
the repository root):

```sh
python3 review-notes/soak/check_delivery_report_format.py   # §11 labels + verdict value
python3 review-notes/soak/check_report_consistency.py       # gate statuses agree in all 3 docs
```

Evidence artifacts land in `review-notes/soak/` and
`review-notes/browser-audiobook-progress.md`.

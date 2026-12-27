# Verification record — static Pandrator browser audiobook

Execution guide: `static-pandrator.md` (§7 gate matrix). Updated
2026-09-26 UTC after the full §8 gate battery. Companion to
`browser-audiobook-progress.md`; the §11 release report lives in
`browser-audiobook-delivery-report.md`.

Status vocabulary:

- **PASS** — the listed command ran green in this iteration (or the
  cited e2e/integration assertion ran green inside the §8 battery).
- **OPEN** — automated evidence exists but the gate's explicit finish
  criterion is unmet (usually a human step or a running measurement).
- **BLOCKED** — cannot be satisfied on this host; recorded as an open
  gate per §7 ("a blocked hardware check is an open gate, not a
  passing result").
- **PARTIAL** — most evidence green, one named sub-item pending.

## §7 V1 gate matrix

| ID  | Status                                      | Evidence (2026-09-26 battery unless noted)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| G01 | PASS                                        | `npm run build` + `test:e2e` 26/26: `shell.spec` asserts static-assets-only load, hash navigation, and **no `/api/` or model-server requests** against `serve-static.mjs`                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| G02 | PASS                                        | `test:wasm` 20/20 (Pyodide parity, fixture hashes) + native `pytest tests/test_browser_text_pipeline.py` … + e2e import-through-text-worker assertions                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| G03 | PASS                                        | `test:unit` 108/108 + `test:integration` 85 + fixtures (`--verify` 14 fixtures unchanged): EPUB spine, TXT/BOM, Unicode, long sentences, chapter boundaries, markup 5/5 (ODT added); TXT also accepts BOM-marked UTF-16/32 (native 87 + 2 subtests, UTF-16 e2e, ODT e2e)                                                                                                                                                                                                                                                                                                                                                             |
| G04 | OPEN                                        | `test:tts-real` PASS `backend=wasm sampleRate=24000 duration=26.225s peak=0.5863 rms=0.0691` + e2e `tts.spec` real WAV; **human audible-intelligibility listen pending**                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| G05 | PASS | 2026-09-26 hardware follow-up: Windows Edge 154 / RTX 3070, real WebGPU FP32 and forced WASM Q8; observed 2,088 compute dispatches / 650 submissions versus zero on WASM. Failed GPU model initialization recovers through the UI. See `web-browser/WEBGPU-VERIFICATION.md` and `web-browser/tests/webgpu-hardware-20260926.json`. |
| G06 | PASS                                        | e2e `offline.spec` G06: corrupted cached asset fails verification, model-cache removal recovers (5.2m) + M09.5 cancel/retry (2.8m) + integration `offline.test` 6/6 (26/26 run)                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| G07 | PASS                                        | integration `recovery.test` 6/6 + e2e offline resume assertion (completed takes keep hashes, missing items resume in order)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| G08 | PASS                                        | integration `generation.test` 10/10 (one edited passage changes, others persist, take survives failure) + regeneration e2e coverage                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| G09 | PASS                                        | integration cancellation/revision tests inside `generation.test` / `recovery.test` (stale/old-revision results cannot land)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| G10 | PASS                                        | e2e `multitab.spec` G10: second tab observes, cannot race (2.3m; final run)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| G11 | PASS                                        | integration `recovery.test` + `quota.test` 7/7 (interrupted commit, missing file, quota exhaustion)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| G12 | PASS (structural) / PARTIAL (audible joins) | integration `export.test` 10/10 (independent decode, sample/duration checks, WAV header exactness) + e2e `m4b.spec` Nero chapters (3.5m final run); **audible joins = human listen, not performed → gate held with G04**                                                                                                                                                                                                                                                                                                                                                                                                             |
| G13 | PASS                                        | `EXPORT_SOAK=1` M08.15: **10.05 h audio → 289 MB MP3, bounded buffers, three runs: 638,571 ms (2026-09-25 leg 2), 708 s (51.1×, heap +57 MB), 681 s (53.1×, heap +91 MB)**                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| G14 | PASS                                        | Real book `run-realbook.mjs` (Dr. Jekyll & Hyde, Gutenberg #43, 910 segments): **8,627.4 s audio (2.40 h) completed, ok:true, 0 incidents** — wall60 sustained-inference milestone `2026-09-25T17:43Z` in the 15.9 h session (`realbook-20260925T161541134Z.json`, 2,518 samples, heap steady 10 MiB); completion report `realbook-20260926T091443538Z.json` (910/910, wasm/q8 af_heart, book MP3 139,779,072 B + 10 distinct chapter MP3s summing to 1.000× book, heap 45 MiB vs 512 budget). Run surfaced and fixed two real bugs: worker clip-rejection on peaks >1.0 (→ `pcm.ts` normalization) and driver case/selector defects |
| G15 | PASS                                        | e2e `offline.spec` full offline journey: warm online → import, synthesize, generate, export, resume fully offline (8.2m, 26/26 run); SW activated strictly before reload (warm race fixed — `web-browser/VERIFICATION.md` §7.5)                                                                                                                                                                                                                                                                                                                                                                                                      |
| G16 | PASS                                        | integration `backup-roundtrip.test` (text, settings, selections, audio hashes)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| G17 | PASS                                        | e2e `ux.spec`: keyboard-only navigation + large segment list paged (G17)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| G18 | PASS                                        | native focused pytest **87 passed + 2 subtests** (browser text pipeline incl. markup converters + UTF-16/32-BOM TXT + 3 ODT tests, web dispatch, audiobook chunking); ffmpeg-absent warning = recorded env deviation                                                                                                                                                                                                                                                                                                                                                                                                                 |
| G19 | PASS                                        | cold `npm --prefix web-browser ci` 2026-09-26 09:27 UTC → full §8 chain every stage exit 0 (`soak/battery-20260926.log`) + e2e **25/25** after the G15 fix (`soak/e2e-final-20260926.log`), re-run **26/26** at iteration 4 (`soak/e2e-iter4-20260926.log`)                                                                                                                                                                                                                                                                                                                                                                          |

Hardware follow-up: G05, M00.5, M03.4 and M03.5 now have real-hardware
evidence. The GPU portion of M10.6 is covered; its other checks retain their
earlier evidence. The original checklist snapshot below has not been rewritten.

## Original milestone checklist snapshot (as tracked in `static-pandrator.md`)

- **M00–M10 (V1)**: implemented and gated iteration-by-iteration (see
  progress file, "Status: passed" per milestone). §6 checkbox sweep
  **completed 2026-09-26** — 127 checked; 15 remain open by design:
  WebGPU hardware (M00.5, M03.4, M03.5, M10.6), human listening
  (M03.3, M03.9, M08.10, M08.14), M11.10 two-player matrix, and the
  M12.2–M12.7 backlog.
- **M11 (V2)**: M11.1–M11.9 **[x]**; M11.4 closed this iteration (page
  provenance + filter + manual-correction workflow, e2e-backed);
  **M11.10 [ ]** — two-independent-player matrix is a human run.
- **M12 (expansion)**: **M12.1 [x] this iteration** (per-chapter and
  per-segment preset voices, effective voice recorded per take, export
  ordering verified; integration + e2e). M12.2–M12.7 remain open by
  choice; no V1/V2 gate depends on them.

## Run summary (this iteration's §8 battery, fresh 2026-09-26)

```text
npm ci            EXIT=0  (cold install from lockfile, 09:27 UTC)
assets:prepare    EXIT=0  (python pack + runtime asset staging)
check             EXIT=0  (svelte-check 0 errors, 0 warnings)
lint              EXIT=0  (prettier/eslint clean; re-run clean after G15 fix)
test:unit         EXIT=0  (105/105, 16 files)
test:wasm         EXIT=0  (20/20 parity)
test:integration  EXIT=0  (83 passed, 1 env-gated skip [M08.15 EXPORT_SOAK])
build             EXIT=0  (dist 453.7 MiB)
test:e2e          EXIT=0  (25/25 in 29.1m post-fix; the pre-fix chain run was
                          24/25 — G15 warm race, now fixed and documented in
                          VERIFICATION.md §7.5)
EXPORT_SOAK=1     EXIT=0  (G13, above)
test:tts-real     EXIT=0  (G04 automated part: wasm, 26.225s, peak 0.5863,
                          rms 0.0691, engine 5,333ms, synthesis 151,116ms)
native pytest     84 passed + 2 subtests (G18; +4 UTF-16/32-BOM tests at iteration 4)
```

Logs: `soak/battery-20260926.log` (chain through build),
`soak/e2e-final-20260926.log` (25/25), `soak/tts-real-20260926.log`,
`soak/battery-iter4-20260926.log` (8 stages exit 0),
`soak/e2e-iter4-20260926.log` (26/26).

Audit iteration 3 re-run (report-format fixes, same tree):

```text
check / lint / unit 105 / wasm 20 / integration 83+1   all EXIT=0
npx playwright test    EXIT=0  (25/25 in 29.2m — soak/e2e-iter3-20260926.log)
check_delivery_report_format.py   EXACT MATCH — 15/15 §11 labels,
                                  verdict value 'incomplete candidate'
check_report_consistency.py       CONSISTENT — G01–G19 agree in all
                                  three docs; non-PASS = G04/G05/G12
```

Audit iteration 4 re-run (UTF-16/32 TXT input added, same tree):

```text
check / lint / unit 105 / wasm 20 / integration 83+1
  / fixtures --verify 13 / native pytest 84+2 / test_lanes check
                                                    all EXIT=0
npx playwright test    EXIT=0  (26/26 in 29.3m — soak/e2e-iter4-20260926.log;
                                includes the new UTF-16 TXT → Review test)
npm run test:tts-real  PASS    (backend=wasm, 26.225s, peak 0.5863,
                                rms 0.0691, engine 5,373ms)
check_delivery_report_format.py   EXACT MATCH — 15/15 §11 labels,
                                  verdict value 'incomplete candidate'
check_report_consistency.py       CONSISTENT — G01–G19 agree in all
                                  three docs; non-PASS = G04/G05/G12
```

Audit iteration 5 re-run (ODT input + SRT output added, same tree):

```text
check / lint / unit 108 (17 files) / wasm 20 / integration 85+1
  / fixtures --verify 14 / native pytest 87+2
                                                    all EXIT=0
npx playwright test (targeted)  EXIT=0  (import.spec.ts 15/15 in 1.7m;
                                includes the new ODT markup-contract test
                                at 7.2s; full 26/26 suite not re-run this
                                pass — no change to covered paths outside
                                import/export)
npm run test:tts-real  PASS    (backend=wasm, 26.225s, peak 0.5863,
                                rms 0.0691, engine 5,227ms,
                                synthesis 150,595ms, TTS_EXPECT_BACKEND=wasm)
check_delivery_report_format.py   EXACT MATCH — 15/15 §11 labels,
                                  verdict value 'incomplete candidate'
check_report_consistency.py       CONSISTENT — G01–G19 agree in all
                                  three docs; non-PASS = G04/G05/G12
```

## Known blind spots (per §7 memory-evidence rule)

- JS heap only: Chromium exposes no WASM/ORT/GPU memory figure to the
  page (recorded in the soak JSON `memory.blindSpot`); driver RSS from
  `ps` covers the process tree, not GPU/driver side.
- Soak `inference.backend/voice` are `null` under UI scraping —
  backend/voice are read from IndexedDB take records instead
  (AGENTS.md note).
- This iteration's earlier battery ran `npm run build` while the real-book
  soak browser was active (§8 ordering vs AGENTS.md soak rule); no
  incident was recorded (service worker served cached chunks, tab
  never reloaded); rule conflict logged, soak closed, `dist/` rebuilt
  clean (09:27 UTC) and the full §8 sequence re-run from a cold
  `npm ci` (log `soak/battery-20260926.log`).

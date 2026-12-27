# Delivery report — static Pandrator (browser audiobook)

Hardware follow-up: G05 now passes on Windows Edge / RTX 3070;
see `web-browser/WEBGPU-VERIFICATION.md`. Original full-suite and soak
results below are retained; only focused checks were rerun for this follow-up.

Fills the §11 template of `static-pandrator.md`. Evidence detail:
`browser-audiobook-verification.md`; iteration log:
`browser-audiobook-progress.md`. Written 2026-09-26 UTC.

```text
Implemented release: incomplete candidate
  — V1 (M00–M10) implemented; all fully automated gates PASS; release
    held open by the OPEN/BLOCKED/PARTIAL gates below (human audible
    listen G04, audible export joins G12, two-player matrix M11.10).
    Hardware follow-up passes G05; see web-browser/WEBGPU-VERIFICATION.md.
  — V2 partial: M11.1–M11.9 (incl. M11.4) and M12.1 implemented;
    M11.10 open (human); M12.2–M12.7 are the declared backlog.

Repository commit / working changes:
  — Base commit b7d23ae38853edb3ed328a63e9f533ae479d8e68
    ("Build generation editing and historical settings controls").
  — Uncommitted working tree (15 git entries at report time): 6
    modified (AGENTS.md, README.md, audiobook_chunking.py,
    footnotes.py, text_preprocessor.py, test_lanes.py) + untracked
    web-browser/, pandrator/browser_core/, text_segments.py,
    static-pandrator.md, tests/test_browser_text_pipeline.py, and the
    four review-notes/ entries (this report, progress, verification,
    soak evidence). No commits were requested by the user.

Static build location:
  — web-browser/dist (produced by `npm run build`; served only by
    scripts/serve-static.mjs with documented headers, optionally
    fronted by a Cloudflare tunnel — no application API).

Install, build, and preview commands:
  — All commands run from the repository root:
  — npm --prefix web-browser ci
  — npm --prefix web-browser run assets:prepare
  — npm --prefix web-browser run check
  — npm --prefix web-browser run lint
  — npm --prefix web-browser run test:unit
  — npm --prefix web-browser run test:wasm
  — npm --prefix web-browser run test:integration
  — npm --prefix web-browser run build
  — npm --prefix web-browser run test:e2e
  — npm --prefix web-browser run preview:static   (dist --port 4173,
    --cross-origin-isolated)
  — separately: test:tts-real, test:soak / scripts/run-realbook.mjs,
    EXPORT_SOAK=1 ten-hour export

Supported inputs and outputs:
  — Inputs: EPUB; TXT (UTF-8 ±BOM, BOM-marked UTF-16/32); pasted text;
  text-native PDF (pdf.js,
    lazy); HTML; Markdown; FB2; DOCX; ODT (stdlib-only Python importers
    shared with the native app). Scanned/image-only PDFs are refused
    with a clear message (no OCR by design, M11.3).
  — Outputs: full-book MP3, M4A, M4B (Nero/chpl real chapters, title/
    author/cover, streaming writer), book/chapter WAV, chapter MP3,
    TXT export of chaptered text; narration-timed SRT cues (one cue
    per selected ready take, export-plan frames); per-segment WAV
    playback.
  — Formats/limits: see README matrix (open-chapter EPUBs; DOCX text
    runs; no OCR, no DRM, no cloud TTS).

Tested browser / OS / hardware:
  — Chromium 149.0.7827.0 (Playwright headless shell), Linux ARM64
    host ("2-core ARM, 11.65 GiB RAM" per soak memory budget),
    crossOriginIsolated=true, 24 kHz audio path.
  — Original ARM qualification: no WebGPU (navigator.gpu absent).
    Follow-up: Windows Edge 154.0.4258.37, NVIDIA RTX 3070, driver
    581.57; WebGPU FP32 and forced WASM Q8 both pass (G05).
    Evidence: web-browser/tests/webgpu-hardware-20260926.json.

Pinned model / voice / runtime versions:
  — onnx-community/Kokoro-82M-v1.0-ONNX @ 1939ad2a8e416c0acfeecc08a694d14ef25f2231
  — kokoro-js 1.2.1, onnxruntime-web 1.22.0-dev.20250409-89f8206ba4
  — 17 English preset voices; runtime identity string
    kokoro-js@1.2.1+onnxruntime-web@1.22.0-dev (manifest).

Measured first download / load / generation performance:
  — Cold real-book run: 147 s from start to first "Generating" state
    (Pyodide + model staging on first pass), first sample at +148 s.
  — Real synthesis smoke (production build, `test:tts-real`): engine
    init 5.3 s, synthesis 151 s wall for a 26.2 s fixture narration
    slice (WASM backend on this 2-core ARM; earlier run 8.0 s / 175 s).
  — Sustained throughput observed in the book soak: ~6–9 s/segment
    wall on this 2-core ARM under concurrent load.
  — Ten-hour export: three measured runs — 638.6 s (2026-09-25
    battery leg 2), 708 s (51.1× realtime, heap +57 MB), 681 s
    (53.1×, heap +91 MB earlier standalone).

Real-book test duration and result:
  — dr-jekyll-and-mr-hyde.epub, 139,209 chars → 10 chapters / 910
    segments, run scripts/run-realbook.mjs with per-segment sample
    JSON. 60-minute sustained-inference milestone met
    (wall60 2026-09-25T17:43Z, audio60 2026-09-25T23:57Z).
  — FINAL: **910/910 segments, 8,627.4 s of real audio (2.40 h),
    export ok:true, 0 incidents** in the completion run
    (`realbook-20260926T091443538Z.json`). Evidence chain across the
    five reports in `review-notes/soak/`:
      · `realbook-20260925T161541134Z.json` — 15.9 h sustained
        session, 2,518 samples, 907/910, heap steady **10 MiB**
        (budget 512), driver RSS ≤147 MiB, wall60 + audio60 set.
      · `realbook-20260926T084255281Z.json` — last 3 segments
        completed after the clip fix (910/910).
      · `realbook-20260926T091443538Z.json` — canonical completion:
        backend wasm/q8, voice af_heart, Kokoro rev 1939ad2a,
        Chromium 149, cross-origin isolated, heap 45 MiB at finish,
        book MP3 139,779,072 B + **10 chapter MP3s all distinct md5**
        whose byte sum is 1.000× the book (chapter-scope export
        verified), zero incidents.
  — The soak caught two real defects, both fixed and re-verified:
      · `src/workers/tts.worker.ts` rejected any take whose model
        output peaked slightly above 1.0 (1.0019–1.153 observed on
        three paragraphs) with a hard throw — the last 3 segments of
        the book could never complete (deterministic failure loop).
        Fix: `src/lib/tts/pcm.ts` `sanitizeModelAudio()` normalizes
        the whole buffer when |peak|>1 (shape-preserving, never
        clips, records `normalizedFrom`), worker records
        `peakNormalized: true`; 4 new unit tests, unit 105/105.
      · `scripts/run-realbook.mjs` loop-compare bug (`Completed` vs
        `completed`) and Download `.first()` selector re-downloading
        the book for every chapter — driver fixed (case-insensitive
        state check; download resolved from the durable export record
        in IndexedDB kv `exports:<projectId>`). App code was not at
        fault: chapter plans were correct.

Ten-hour synthetic export result:
  — PASS (M08.15/G13): 10.05 h audio → 289 MB MP3, bounded buffers,
    three measured runs: **638,571 ms** (2026-09-25 battery leg 2),
    708 s (51.1× realtime, heap +57 MB), 681 s (53.1×, heap +91 MB).

Recovery, offline, backup, and quota results:
  — Integration: recovery 6/6, offline 6/6, quota 7/7,
    backup-roundtrip green (same battery).
  — E2E (26/26, iteration-4 run 2026-09-26): full offline journey
    (import→synthesize→generate→export→resume with network disabled)
    8.2 m; corrupted-asset verification + model-cache removal
    recovery 5.2 m; cancel/retry 2.8 m; multi-tab ownership 2.3 m.

Existing application regression results:
  — Native focused pytest: 87 passed + 2 subtests (browser text
    pipeline incl. markup converters + 3 new ODT tests, web dispatch,
    audiobook chunking) — ffmpeg absent in container = recorded
    deviation.
  — Post-fix verification (2026-09-26): cold `npm ci` 09:27 UTC →
    full §8 chain every stage exit 0; lint/e2e/tts-real re-run after
    the G15 warm fix. Logs `review-notes/soak/battery-20260926.log`,
    `e2e-final-20260926.log`, `tts-real-20260926.log`.
  — e2e 26/26 passed at iteration 4 (29.3 min, adds the UTF-16 TXT
    import test; prior runs were 25/25 twice — 29.1 min and a 29.2
    min iteration-3 re-run on the same tree), G15 offline journey
    8.2 m on the first reload each time. The chain run was 24/25: G15's
    warm helper could
    pass its settle check while an install was still in flight, so the
    reload ran uncontrolled. Fixed in `tests/e2e/offline.spec.ts`
    (settle now requires `active.state === 'activated'`, plus the
    one-reload recovery the app's status line documents); full
    diagnosis in `web-browser/VERIFICATION.md` §7.5.
  — unit 108/108 (incl. new SRT `subtitles.test.ts` 3/3),
    integration 85 + 1 skip (incl. 2 new SRT tests), wasm 20/20,
    lint/check clean, tts-real PASS (wasm, 26.225 s, peak 0.5863,
    rms 0.0691, engine 5,227 ms, synthesis 150,595 ms, fresh
    2026-09-26); targeted `import.spec.ts` 15/15 incl. the new ODT
    contract test (shared narration fixture, 196 chars, 2 chapters).
  — Report parseability (audit iteration 3):
    `review-notes/soak/check_delivery_report_format.py` → 15/15 exact
    §11 labels, verdict value valid;
    `check_report_consistency.py` → G01–G19 agree across this report
    and both verification files (non-PASS = G04/G05/G12).

Failed or blocked release gates:
  — G04 audible-intelligibility: OPEN for the human listen (automated
    real-synthesis evidence PASS: peak 0.586 / rms 0.069).
  — G12 export correctness: PARTIAL — structural elements green
    (independent decode, take order, sample/duration checks); the
    audible-joins element belongs to the same human listen as G04.
  — M11.10 (two independent players): OPEN — human matrix.
  All other §7 gates PASS, including G14 (real-book scale) and G19
  (fresh `npm ci` 2026-09-26 09:27 UTC → full §8 chain exit 0,
  e2e 26/26, tts-real PASS).

Known limitations:
  — Original ARM host lacked WebGPU. Follow-up on Windows Edge 154 /
    RTX 3070 passes G05 (real FP32 GPU compute + forced WASM Q8).
    Other GPUs and GPU full-book endurance remain untested.
    JS-heap-only memory visibility blind spot remains.
  — Human steps outstanding: audible listen (G04) + two-player M4B
    matrix (M11.10); mechanical chapter/text inspection done for
    M10.3 (sizes, md5s, final-paragraph take) without human listening.
  — Battery ran `npm run build` while the soak browser was active
    (§8 ordering vs AGENTS.md soak rule); zero incidents observed
    (SW-served cached chunks, no reload); dist rebuilt clean at
    09:27 UTC after the soak — logged as a process deviation.
  — M12.2–M12.7 (languages, pocket/clone TTS, OCR, transcription, LLM
    cleanup, video dubbing) intentionally not started.
  — Original §6 checkbox snapshot (superseded for WebGPU by the
    hardware follow-up): every V1 milestone task
    checked except the ones open by design — M00.5/M03.4/M03.5/M10.6
    (WebGPU hardware), M03.3/M03.9/M08.10/M08.14 (human listen),
    M11.10 (two-player matrix), and the M12.2–M12.7 V2 backlog.

Next milestone, if any:
  — V1 sign-off pending the human gates (audible listen + M11.10
    players). G05 hardware verification is complete on the recorded desktop.
```

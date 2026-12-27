# Whole-book reliability follow-up — 2026-09-27

Routine validation should use short representative fixtures. Full-book inference
and long export soaks are opt-in and should require an explicit request.

## Changes

- Progress reads segment/take metadata in one IndexedDB transaction, replacing
  thousands of individual reads after each take. Audio stays in per-take files.
- Generate selects newly produced or reused audio matching the requested settings;
  older takes remain available. Returning to earlier settings avoids new inference.
- Workflow controls wait for startup recovery, avoiding stale job state on reload.
- Recovery also handles streaming exports stored in `kv`: interrupted output is
  discarded and its record becomes retryable, while ready exports are preserved.

These changes are confined to the browser component; native Pandrator was not
changed in this pass.

## Recorded results

[Machine-readable evidence](tests/whole-book-firefox-20260927.json).

Native Windows Firefox 156.0.1 / RTX 3070 generated all 910 segments of the complete
_Dr. Jekyll and Mr. Hyde_ fixture, spanning ten chapters. Every take reports
WebGPU/fp32; there were no synthesis errors or duplicate segment takes. Closing
and reopening the tab preserved eight saved takes and resumed the remaining work.
All 910 texts, chapter assignments and boundaries match the native preprocessing
result, apart from the deliberate opening edit from “Mr.” to “Mister”.

The first five completed takes required 85 observed database reads after batching,
versus 10,992 before. The observed browser process working set peaked at 3,553.8 MiB;
this covers the isolated Firefox process tree, excludes GPU VRAM, and is not a
measurement of the JS heap or proof of native allocator release.

The whole-book WAV is 419,516,444 bytes (8,739.925 seconds including pauses). The
whole-book MP3 is 69,919,872 bytes. Nine chapter MP3 exports completed; the optional
last chapter-export run was stopped to honor the user's preference for shorter
testing. The raw harness therefore ends with an intentional browser-close error,
not a full-suite PASS.

A quick independent check verified the WAV frame count, every planned pause's
zero samples, and zero waveform jumps at segment/pause boundaries. The whole-book
and nine saved chapter MP3s have readable metadata and expected durations. No
full independent audio decode or transcription pass was run. Human listening
gates G04/G12 remain open; numerical continuity does not certify natural pacing.

The separate synthetic export soak streamed 10.05 hours to a 289 MB MP3 in 356 s,
with measured peak growth of 41 MB JS heap and 63 MB ArrayBuffers. It did not
perform ten hours of model inference.

## Checks run

From this project directory:

- `npm run check`: no errors or warnings.
- `npm run lint`: passed.
- `npm run test:unit`: 133 passed.
- `PYTHON=/tmp/pandrator-static-venv/bin/python npm run test:integration`:
  93 passed, opt-in soak skipped in this normal invocation.
- `npx playwright test tests/e2e/recovery.spec.ts`: passed.
- `npx playwright test tests/e2e/review-speech.spec.ts`: passed, including
  regeneration selection and reuse when returning to an earlier speed.
- `EXPORT_SOAK=1 npx vitest run --config vitest.integration.config.ts tests/integration/export-soak.test.ts`:
  passed separately.
- `npm run build`: passed before the hardware run; `dist` was not rebuilt under it.
- `git diff --check`: passed.

Initial browser-test failures were corrected harness issues: hash-only navigation
did not rerun an init script; an assertion saw the previous completed state before
a new generation published; Firefox `innerText` capitalized “Interrupted”. The
startup race has separate deterministic regression coverage with delayed recovery.

Local artifacts (outside Git): `/tmp/pandrator-firefox-book-fixed/`. It contains
`report.json`, `quick-audio-check.json`, the book WAV/MP3, completed chapter MP3s,
and nine eight-second chapter-boundary clips under `joins/`. The isolated test
browser and server were stopped; its profile path remains in the raw report.

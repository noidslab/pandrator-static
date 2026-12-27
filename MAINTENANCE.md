# Standalone maintenance

This project builds and runs without a Pandrator checkout or server. Browser
code lives in `src/`; the portable Python snapshot lives in `python/`. The build
packages only local sources. `python/UPSTREAM.json` records provenance, and
[CONTRACT.md](CONTRACT.md) defines the adapter interface owned by this project.
The upstream developer has no compatibility or CI obligations for this app.

## Development

Use Node 24 and Python 3.11+. From this directory:

```sh
npm ci
npm run build
npm run preview:static
```

The server listens at http://localhost:4173. For UI development after asset
preparation, use `npm run dev`. Set `PYTHON` to choose the build interpreter.
Model/runtime assets are staged automatically and ignored by Git. The extracted
local workspace includes independent cached copies to avoid downloading again;
a fresh checkout downloads assets during its first build.

## Focused verification

```sh
npm run pack-python
node scripts/stage-runtime-assets.mjs
npm run test:contract
npm run test:unit:fast
npm run test:wasm
npm run check
```

Integration export tests need `python -m pip install -r tests/requirements.txt`.
Then run `npm run test:integration`. `npm run lint` checks source and formatting.
Build before running browser tests. Long books and soaks remain opt-in.

`.github/workflows/check.yml` runs model-free checks including the adapter
contract and CPython/Pyodide parity. `runtime.yml` qualifies runtime-related
changes with staged assets and production browser tests; it can also be started
manually. Neither workflow installs desktop Pandrator or accesses a sibling repo.

## Extraction and history

The original Pandrator checkout is preserved at `native-pandrator/`, including
its static app and Git history. The standalone static project is now the workspace
root at `/root/Pandrator`. The nested checkout is excluded from Git and lint. This
folder is the independent continuation; it has no automatic synchronization back
to the original. Review changes and commit them here. No remote is configured.

Previous GPU, whole-book and release reports are historical evidence from the
monorepo. They do not establish that every test was rerun after extraction.
Human listening and audible-join gates remain open; see `VERIFICATION.md` and
`docs/history/`. `static-pandrator.md` is the unchanged original specification.

## Book details and browsing (September 28 follow-up)

Book metadata is optional on `ProjectRecord` (`author`, `coverDataUrl`) so existing
projects need no schema migration. Covers are PNG/JPEG data URLs capped at 2 MiB;
this keeps them in the same backup/checksum transaction as book details, rather
than introducing another orphan-file lifecycle. Metadata edits merge into the
latest project record and do not invalidate speech. Backups validate cover data
before restoring. New exports reuse title/author/cover; existing exported files
remain snapshots.

`text/book-metadata.ts` reads only EPUB container/OPF/cover entries using the
existing bounded ZIP reader. DOCX/ODT properties, HTML title/author and explicit
TXT/Markdown labels are best effort. No remote lookup or guessing from prose.
Missing/malformed metadata does not reject a readable book. `BookDetails.svelte`
provides edits and extraction from the original file for older projects.

There is one page and one open book (`src/lib/book/workspace.ts`,
`settings:activeProject`). `App.svelte` shows the start page without a book and
`Book.svelte` with one; the address names no screens. Clearing stops playback,
recording and saving first (`BookSession.leave`), then removes the records in one
transaction and the files after it. Nothing is cleared while another tab records
or saves. A tab that becomes visible follows what another tab opened or cleared.
After a reload, `App.svelte` resumes the job that startup recovery marked as
interrupted. Books of versions that kept several are never removed unasked.

GPU generation accepts 1–4 workers; one is the default, 3–4 are experimental.
Each extra lane owns a model and is disposed after the run. Existing publish,
lock, cancellation and ordering rules apply to all lanes. See PERFORMANCE.md for
bounded hardware evidence; no claim of a four-worker speedup is made.

## Streamlined interface

Review now exposes chapter inclusion and a read-only, single-open-chapter reading
view (six passages per page; everything initially closed). Legacy text repair
and voice-override APIs remain available internally for compatibility, with their
storage tests retained; they are not UI actions. Generate owns the sole
SpeechPreview instance and its settings. Import and Review do not mount a speech
engine. BookDetails displays the book identity on each step, with its editor
exposed only in Review. Listen is playback-only; Generate refreshes outdated
recordings. Device/cache diagnostics live under the header disclosure, except
required capability failures which remain visible.

Focused UI verification: book-flow, review-performance and ux Playwright specs
(small fixtures, no model inference), plus type checking and focused lint.

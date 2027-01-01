# Pandrator Static — standalone audiobook app

A fully static build of Pandrator that turns books into audiobooks entirely in
the browser: no server, no install, no API. It runs the same pipeline logic as
the desktop edition (import → chapters → voice → recording → listening → saving) and
reuses the original Python for text extraction, cleanup, chunking and chapter
detection — loaded through Pyodide inside a worker — while synthesis, playback
and encoding stay on the web side (ONNX Runtime Web, AAC and MP3 encoders in workers).

Performance measurements and narration defaults are documented in
[PERFORMANCE.md](PERFORMANCE.md).

Current maintenance architecture, checks and remaining work live in
[`MAINTENANCE.md`](MAINTENANCE.md). Historical release gates remain in
[`VERIFICATION.md`](VERIFICATION.md) and the
[delivery report](docs/history/browser-audiobook-delivery-report.md).

## Usage guide

### Make an audiobook

1. Open the site in a desktop browser. A graphics card makes converting much faster.
2. Choose a book (EPUB, PDF, DOCX, TXT and others), drop it on the page, or paste text.
3. Pick a voice and a speed. **Try this voice** speaks the current passage.
4. Untick chapters you do not want, and choose a format next to **Save audiobook**.
5. Press **Start converting** and keep the tab open. The finished audiobook
   downloads by itself.

You can press **Play** as soon as converting has started. To begin with another
book, press **Clear and start over**. [One page, one book](#one-page-one-book)
describes every button.

### Run it on your own computer

You need Node.js 20.19 or newer (22.12 or newer for version 22) and Python 3.11 or
newer. In the project folder:

```sh
npm ci                     # once, and after dependency updates
npm run build              # makes the finished site in dist/
npm run preview:static     # serves it at http://127.0.0.1:4173
```

The first build downloads the voices, so it takes a while; later builds reuse them.
Stop the server with Ctrl+C. To use another port:

```sh
npm run preview:static -- --port 8080
```

Books are stored per address, port included: a book saved at `:4173` does not
appear at `:8080`.

### Host it on another server

`dist/` is the complete site, about 800 MB, and needs no backend or database. Copy
its contents to any static file server, at the top level or in a subfolder such as
`/audiobooks/`. `dist/` is not in Git, so run `npm run build` first.

The server must:

- **use HTTPS.** Only `localhost` and `127.0.0.1` work without it.
- **accept files of 25 MB.** The build cuts larger voice files into parts, and the app
  joins them again while it downloads.
- **send JavaScript for `.mjs` files** (`Content-Type: text/javascript`), and
  `application/wasm` for `.wasm`.

Two headers are optional. They let converting on the CPU use several cores; the GPU
does not need them. Hosts that read a `_headers` file, such as Cloudflare Pages and
Netlify, get them from the one in `dist/`; it must be in the top folder of the site.

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

For nginx, inside a `server` block that already has HTTPS:

```nginx
location /audiobooks/ {
    alias /var/www/audiobooks/;    # the contents of dist/
    add_header Cross-Origin-Opener-Policy same-origin;
    add_header Cross-Origin-Embedder-Policy require-corp;
}
```

Older nginx versions do not know `.mjs`. If books fail to open, add `mjs` to the
JavaScript line in `mime.types`.

[Tested host requirements](#tested-host-requirements) has the details.

#### Cloudflare Pages

The free plan is enough. Build on your own computer, then upload the folder:

```sh
npm run build
npx wrangler login
npx wrangler pages deploy dist --project-name my-audiobooks
```

### Put your own menu around it

Another site can serve the app with its own menu bar. The app draws only inside
`<div id="app">`, so the menu goes above that, in the other site's copy of
`index.html`. Change the built file instead of writing a new one: its script names
change with every build.

Save this as `add-menu.mjs` in the other site's project:

```js
import { readFileSync, writeFileSync } from 'node:fs';

const [page, menu] = process.argv.slice(2);
const html = readFileSync(page, 'utf8');
const app = '<div id="app"></div>';
if (!html.includes(app)) throw new Error(`${page} has no ${app}`);
writeFileSync(
  page,
  html
    .replace('</head>', () => '  <link rel="stylesheet" href="./site-menu.css" />\n  </head>')
    .replace(app, () => `${readFileSync(menu, 'utf8')}\n    ${app}`)
);
```

Write the menu in `menu.html`, for example:

```html
<nav class="site-menu">
  <a href="/">Home</a>
  <a href="/about" target="_blank">About</a>
</nav>
```

Then, each time the app is updated, make a fresh copy and add the menu to it. Here
`public/audiobooks` is the folder the other site serves:

```sh
rm -rf public/audiobooks
cp -r /path/to/this-project/dist public/audiobooks
cp site-menu.css public/audiobooks/
node add-menu.mjs public/audiobooks/index.html menu.html
```

Good to know:

- **Leaving the page stops converting.** Finished passages are kept, and **Continue
  converting** goes on from there. `target="_blank"` on menu links avoids it.
- **Keep styles apart.** The app styles all buttons and fields on the page, and broad
  rules such as `a { … }` in your stylesheet change the app. Use class names.
- **Host menu images and fonts yourself.** With the two headers above, browsers block
  most files from other sites.
- **Do not put menu files in a folder called `assets`.** The app keeps those for
  offline use and would go on showing old versions.
- **Copy the files; do not load the scripts from another address.** Browsers do not
  allow the app's background workers across sites.

### Update it

Run `npm run build` again, and copy `dist/` again if another server hosts it. Visitors
get the new version after closing every tab of the site. Their books stay.

## One page, one book

Without a book the page only asks for one: choose a file, drop it anywhere, or
paste text. The book then opens by itself, and everything happens on that page.

- The book, its recordings and the listener's place stay when the page is closed
  or refreshed. A refresh in the middle of recording goes on recording; after
  closing the tab, it waits for **Continue converting** or **Save**.
- **Clear and start over**, at the top, removes the book and its recordings after
  asking, and leads back to the empty page. Dropping another file asks the same.
- Earlier versions kept several books. Those are listed on the empty page until
  they are opened or removed.
- **Start converting** turns the book into audio, from the listener's place on.
  **Pause converting** stops it; what is done is kept. When the whole book is
  converted it downloads by itself, in the format chosen next to **Save audiobook**.
- **Play** only plays. It can start as soon as converting has started, waits for
  audio that is on its way, and goes on through every chapter. Where nothing is
  converted it stops and says so; pausing playback does not pause converting.
- **Save audiobook** converts what is still missing, then downloads the file. M4B
  with chapters is the default; the last choice is remembered.
- A new voice or speed goes on at once if the book is being converted, and otherwise
  waits for **Start converting**. Recordings of the
  earlier voice are kept, so changing back costs nothing.
- **Convert again** (in an opened chapter) gives a new reading of one passage.
  Supertonic and Phonon voices offer it: Kokoro reads the same text the same way
  every time.
- **Try this voice** speaks the current passage without recording the book.
- The voice starts loading while a book is imported or opened, and already when
  the file dialog opens if its files are on this device.
- The screen is kept awake while recording or saving, as long as the tab is
  visible. Browsers do not allow this for a tab in the background.

## Book details

EPUB title, author and cover are imported automatically. Edit and save them under
**Edit book details**; older books can use **Read from original
file**. DOCX/ODT properties, HTML metadata and explicit TXT/Markdown title/author
labels are also recognized. Covers persist across refreshes and project backups,
and are embedded in M4B/M4A exports.

GPU worker counts up to four are optional under **Advanced**; one remains the
default.

## Checks

Tests: `npm run check && npm run lint && npm run test && npm run test:e2e`.
Long-form evidence runs: `npm run test:tts-real`, `npm run test:soak`,
`npm run test:realbook` (see [Tests](#tests)).

Hardware verification: `npm run test:webgpu` requires a real GPU browser and
fails on software adapters or silent CPU fallback. It also tests forced WASM
and UI recovery from a failed GPU session. See
[WebGPU verification](WEBGPU-VERIFICATION.md) for the recorded result and
external-browser instructions.

## Independent Python snapshot

This app does not need the Pandrator repository or a running Pandrator server.
`python/` contains a pinned, MIT-licensed snapshot of the portable text code.
The browser's adapter contract is owned here; see [CONTRACT.md](CONTRACT.md).
Upstream updates are optional and compatibility fixes belong to this project.

`npm run pack-python` packages these local sources under their canonical import
paths. Python 3.11+ is required; no desktop dependencies are needed. Set `PYTHON`
to choose the interpreter. The manifest records source and archive hashes.
CPython and Pyodide tests load the same packaged artifact.

Normal builds do not rewrite test fixtures. Use `npm run fixtures:build` only
when deliberately updating fixture definitions.

## Speech worker lifecycle

Each speech engine queues requests and runs one inference at a time. Successful
model loading, backend selection and asset verification are reused for later
segments in that worker. A warm engine uses already verified in-memory data;
a new worker verifies the cached files again before loading them. Model-cache
removal invalidates in-memory setup before the next request.

Preview cancellation terminates the worker during downloads or inference and
settles queued requests. Worker errors settle the active request; queued work
continues in a fresh worker. Failed WebGPU initialization gets one fresh-worker
WASM retry, and late responses from retired workers are ignored.

`npm run test:tts-real` checks cold and warm real synthesis with the service
worker disabled. The warm run must produce audible audio with zero model
requests and report zero model initialization time. Inference timings are
reported, not used as machine-dependent speed thresholds.

## Speech runtime integration

`src/lib/tts/local-kokoro.ts` uses the public `kokoro-js` constructor,
model/tokenizer fields and `generate_from_ids` method. Upstream code still owns
text normalization and phonemization. The adapter supplies same-origin voice
files and refuses token overflow before inference; it never truncates narration.
An overlong segment reports an error; shorten the source passage and re-import.

Before synthesis, `src/lib/tts/normalize.ts` spells out what upstream reads
wrongly in books: Roman numerals, titles and abbreviations, simple fractions and
a few grammar-dependent words. Stored text, subtitles and edits keep the
author's spelling. The spoken form is part of a take's signature only when it
differs, so improving a rule regenerates just the passages it affects.
`src/lib/tts/trim.ts` replaces the model's 0.8 s of padding around every passage
with a short gap chosen from its closing punctuation; export pauses are added on
top. Takes saved by older builds keep their original padding.

Transformers.js is pinned as a direct runtime dependency. Its public environment
settings disable remote models and independent persistent caches. Vite selects
ONNX Runtime's `onnxruntime-web-use-extern-wasm` export condition; the matching
WASM/module files are staged once outside the app-shell cache. Both CPU and GPU
use that runtime's Asyncify pair, with Q8 and FP32 model weights respectively.
`node scripts/stage-tts-assets.mjs --check` checks staged hashes against the
installed packages as well as the manifest. No minified-source patches or global
fetch overrides are used.

ONNX Runtime Web and its shared Tensor API are pinned to 1.30.0 through explicit
npm overrides. Vite maps Transformers' ORT import to the public `webgpu` entry
(native WebGPU provider). The previous 2025 JSEP runtime produced corrupt audio
on Firefox. See [Firefox qualification](FIREFOX-VERIFICATION.md) before changing
this pin, entry point or staged binary pair.

### Supertonic 3, the second engine

Supertonic voices sit in the same **Voice** menu; the voice alone picks the
engine (`engineForVoice` in `src/lib/tts/voices.ts`). Kokoro stays the default.
`src/lib/tts/local-supertonic.ts` runs its four ONNX models on the same staged
runtime, always at FP32, on the GPU or the CPU.

- It reads characters, not phonemes. `supertonic-text.ts` prepares the text after
  the shared `normalize.ts`; characters it cannot read are skipped and noted.
- Output is converted from 44.1 kHz to Kokoro's 24 kHz (`resample.ts`), so voices
  can change mid-book without touching playback or export. Measured speech energy
  above 12 kHz was 35 dB below the total.
- On the GPU up to four passages share one pass (`GPU_BATCH` in `tts.ts`). The
  first passage of a run is spoken alone, so first audio is not delayed.
- It starts from random noise: generating a passage again gives a new reading.
- A speech worker holds one engine. Changing engines starts a new worker, which
  frees the other model's memory.
- Its files, manifest and offline cache are separate. Updating one engine never
  discards the other's download, and saved audio of one stays valid.

The weights are OpenRAIL-M. Whoever hosts this app passes them on, so the licence
must stay reachable: it ships as `models/supertonic/LICENSE.txt`, and the Book
screen links to it when such a voice is selected. To leave the engine out of a build,
delete `public/models/supertonic` and its staging step in `assets:prepare`.

### Phonon 31M, the third engine

Phonon voices are a third group in the **Voice** menu. `src/lib/tts/local-phonon.ts`
drives the makers' own runtime, the npm package `phonon-tts` (Gradium), on the GPU
or the CPU with the same 8-bit weights.

- The runtime is not bundled. `scripts/stage-phonon-assets.mjs` copies it unmodified
  into `models/phonon/runtime/` and the worker imports it from there. Bundled, its
  WebAssembly would be part of the app shell that every visitor downloads.
- It starts a worker of its own inside the speech worker. Ending the speech worker
  ends both. That worker is `src/workers/phonon.worker.ts`: in Firefox it first makes
  the browser notice GPU results in time (`wake-readbacks.mjs`), then runs the
  published worker.
- Its default is to download models from Hugging Face. The app always passes its own
  file addresses and turns the package's cache off, so nothing leaves this site; an
  e2e test checks that.
- `phonon-text.ts` fixes what the runtime reads wrongly: underscores, slashes, clock
  times, accented letters the model lacks, and passages that stop mid-sentence.
- Speed works from 0.8 to 1.4, the measured range of the model. It is set when the
  model starts, so a new speed restarts it. The Speed field follows the voice.
- It samples with a new seed each time: generating a passage again gives a new reading.
- 12 of the 42 English voices are staged, chosen by their descriptions for calm
  narration. To add one, extend the lock file and `PHONON_VOICES`; a test compares them.

Weights, voices and runtime are Apache-2.0. Other Phonon sizes are not (CC BY-NC).
To leave the engine out of a build, delete `public/models/phonon` and its staging step
in `assets:prepare`.

## Asset integrity and updates

The model's immutable revision and upstream SHA-256 digests live in
`scripts/kokoro-assets.lock.json`, `scripts/supertonic-assets.lock.json` and
`scripts/phonon-assets.lock.json`. Staging verifies reused and downloaded bytes
against that lock before publishing a manifest; it cannot bless a damaged local
file by generating a new checksum. Update the lock deliberately when changing
models, using the pinned upstream files and LFS metadata as the reference.

The GPU model ships as `model_compact.onnx`. `scripts/compact-model.mjs` stores
the decoder weights at half precision plus standard ONNX casts, which the
runtime folds back to FP32 while loading: 219 MB instead of 326 MB, same shaders
and speed. Both the upstream file and the built file are pinned by digest. The
build publishes only files listed in the model manifest.

All manifests require unique, safe relative paths, positive byte sizes and valid
SHA-256 values. Missing required weights, runtime files or voices fail before
initialization. Offline readiness waits for the complete Python/runtime/model
inventory. Cache adoption shares overlapping work and retries failed files.

The service worker versions Python, Pyodide and model caches independently from
manifest contents, with separate names per deployment path. An update waits for
active tabs to close; changing Python does not discard unchanged model downloads.
On a first visit it takes control as soon as it is installed. Downloads stream to
the page while a copy is saved, so progress is live and nothing is fetched twice.
Incomplete shell installations fail. Cache removal waits for ongoing adoption
before deleting staged assets and never changes project storage. Historical
unscoped caches from older builds are left alone rather than risking deletion
of another deployment's assets; browser site-storage controls can remove those.

The [default CI workflow](.github/workflows/check.yml) checks the local adapter
contract, packaging, CPython/Pyodide parity, types, style, and model-free tests.
[Runtime qualification](.github/workflows/runtime.yml) separately checks real
synthesis and browser workflows for relevant changes. Hardware WebGPU remains
an explicit qualification run. No workflow installs desktop Pandrator.

The build cuts every model file above 24 MiB into parts, because some hosts accept no
file above 25 MiB (`scripts/split-large-files.mjs`). `dist/models/*/MANIFEST.json` lists
the parts below the file they belong to, and `src/lib/assets/split-files.ts` joins them
for the speech engines, which ask for the whole file. The service worker saves the
parts. `public/` and the development server keep whole files.

## Tested host requirements

Everything is same-origin static content; there is deliberately **no backend**
(the end-to-end suite asserts `/api` answers 404 and that the page makes zero
cross-origin requests).

| Requirement                                                                                                                                                     | Why                                          | Notes                                                                                                                                                                    |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| HTTPS origin (or `localhost`)                                                                                                                                   | service worker, OPFS, Web Locks              | plain HTTP on a LAN IP disables offline/locking features                                                                                                                 |
| Serve from a directory; subpaths OK                                                                                                                             | relative asset bases everywhere              | `/pandrator/`-style prefixes are exercised by an e2e test (M09.9)                                                                                                        |
| MIME: `.wasm` → `application/wasm`, `.js`/`.mjs` → `text/javascript`, `.json` → `application/json`                                                              | streaming compile, module workers, manifests | any stock static server (nginx, GitHub Pages, S3) gets this right                                                                                                        |
| Headers for the fast path: `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Embedder-Policy: require-corp`, `Cross-Origin-Resource-Policy: same-origin` | cross-origin isolation → multi-threaded WASM | **optional**: without them the app falls back to single-threaded WASM (slower, still functional). `node scripts/serve-static.mjs dist --cross-origin-isolated` sets them |
| SPA fallback: one `index.html` for `/`                                                                                                                          | hash routing — no path rewrites needed       | `scripts/serve-static.mjs` provides it                                                                                                                                   |
| No CORS setup                                                                                                                                                   | every runtime request is same-origin         | model assets are staged into the build at `npm run build`                                                                                                                |

Hosted copies must be served with correct headers for the fast path; e.g.
`npm run preview:static` is the reference implementation used by the tests.

## Required assets and measured sizes

Staged at build time (`npm run assets:prepare`) and pinned by
`dist/models/kokoro/MANIFEST.json` (Kokoro-82M revision
`1939ad2a8e416c0acfeecc08a694d14ef25f2231`, SHA-256 verified before a file
replaces the live copy).

| Asset group                                                       | Files |      Size | When needed           |
| ----------------------------------------------------------------- | ----: | --------: | --------------------- |
| Python core (deterministic ZIP)                                   |     1 |   203 KiB | first import          |
| Pyodide runtime 314.0.7                                           |     6 |  12.9 MiB | first import          |
| Required model set — WASM (q8, Asyncify, af_heart, tokenizer)     |     7 | 114.2 MiB | CPU synthesis         |
| Required model set — WebGPU (fp32, Asyncify, af_heart, tokenizer) |     7 | 235.0 MiB | GPU synthesis         |
| Supertonic model set — GPU or CPU (fp32, Asyncify, one voice)     |     8 | 276.9 MiB | a Supertonic voice    |
| Phonon model set — GPU (8-bit, own runtime, one voice)            |    26 |  67.5 MiB | a Phonon voice        |
| Model manifest inventory (both variants, 16 voices)               |    23 | 330.6 MiB | full staged inventory |
| Supertonic manifest inventory (10 voices, licence)                |    16 | 254.9 MiB | full staged inventory |
| Phonon manifest inventory (12 voices, runtime, licences)          |    40 |  75.6 MiB | full staged inventory |

App-shell chunks are separate and listed in `dist/precache-manifest.json`.
Older `public/` trees may still contain files from earlier staging; the build
leaves them out of `dist`.

Cache-first after first success; a corrupt download fails verification (`.part`
→ rename only after hash match) and surfaces in the UI with recovery paths
(cache removal / retry), which the e2e suite exercises.

## Supported input and output matrix

| Direction | Format                  | Details                                                                                         |
| --------- | ----------------------- | ----------------------------------------------------------------------------------------------- |
| Input     | EPUB                    | reflowable, unencrypted; spine order; footnote/citation filters; front-matter chapter detection |
| Input     | TXT                     | UTF-8 (±BOM) and BOM-marked UTF-16/UTF-32; clear error otherwise (no BOM, invalid bytes)        |
| Input     | Pasted text             | same cleaning/chunking pipeline; `[[Chapter]]` markers honored                                  |
| Input     | PDF (text-native)       | lazy pdf.js; outline/heading chapters, two-column order, running-head removal, rotation guard   |
| Input     | HTML / Markdown         | narrative block + `h1`–`h3` / ATX + setext headings → `[[Chapter]]` markers (stdlib only)       |
| Input     | FB2                     | section titles → chapters; notes/comment bodies skipped; structured invalid-FB2 errors          |
| Input     | DOCX                    | `Heading 1`/`Heading 2`/`Title` styles → chapters; invalid package/zip errors surfaced          |
| Input     | ODT                     | `text:h` + Heading 1/2/Title styles → chapters; spaces/links flattened (stdlib only)            |
| Output    | MP3 (whole book)        | 64 / 96 / 128 kbps, 24 kHz mono, LAME (WebAssembly) in a worker                                 |
| Output    | MP3/WAV per chapter     | one file per detected chapter (V1 requirement 8)                                                |
| Output    | WAV                     | PCM16                                                                                           |
| Output    | M4B                     | default; AAC (WebAssembly, several workers), Nero chapters, author + cover metadata             |
| Output    | M4A                     | AAC without chapters/metadata (same encoder, chapter patch skipped)                             |
| Output    | TXT (narration)         | reviewed text with `[[Chapter]]` markers, whole book or one chapter, re-importable              |
| Output    | SRT (subtitles)         | one cue per selected ready take, timed from export-plan frames (pauses excluded)                |
| Not yet   | Scanned PDF (OCR), MOBI | expansion backlog (`M12` / V2 inputs)                                                           |

Audio intermediate is 24 kHz 16-bit mono ≈ 172.8 MB of PCM per finished hour —
export plans the encode in-page without keeping a second copy of the book.

## Chapters and preview

The chapter list is a checklist and read-only reading view. All chapters start
collapsed. Open one to read six passages at a time; choose which chapters to
narrate. Text editing, splitting, merging, pronunciation rules, and individual
voice overrides are not exposed in this streamlined interface.

The single voice preview is **Try this voice**, below the voice and speed used for
the full book. Changing settings clears old preview audio.

Speed (0.5–2) reaches Kokoro and is recorded with each take. Changing speed makes
existing takes stale. Older takes that recorded a non-default speed without
applying it are regenerated; normal-speed takes remain reusable. Preview audio
is temporary and does not replace a selected, durable take.

Play and Save use the take matching the chosen settings. Earlier takes remain available, and returning to earlier settings reuses matching
audio without running the model again. Startup recovery finishes before the
screens appear; an interrupted save can be started again.

## Generation and export behavior

- Segments are built by the **same Python code as the desktop edition**
  (extraction, source cleanup, chunking with pronunciation hooks, chapter
  boundary detection) running in Pyodide; the browser applies the same defaults
  (`144`-char target, sentence boundaries, hard-overflow threshold).
- Generation is one origin-wide run (Web Locks): pause/resume buttons, durable
  per-segment progress in IndexedDB, safe against worker restarts and tab
  reloads; a second tab observes progress but cannot start a competing run.
- Takes are stored per segment (OPFS), selectable/stale-checkable, with
  regeneration and retention rules identical to the desktop logic.
- Export: scope = whole book or a single chapter; pause spacing follows the
  native rules (300 ms paragraph, 1000 ms chapter, none inside a paragraph), on
  top of the short gap each passage keeps for its closing punctuation.
- Defaults: voice `af_heart`, speed `1.0`, quality `auto` → WebGPU when a real
  device is available, otherwise WASM q8 (single- or multi-threaded depending on
  cross-origin isolation).

## Browser support

- **Chromium-based browsers**: what the suite actually runs on (Playwright
  Chromium, including headless). Uses IndexedDB, OPFS, Web Locks, service
  worker, workers, WASM; WebGPU is optional.
- **WebGPU**: capability is detected and reported in the UI; the qualified
  runs here used the WASM backend (no GPU in the CI host) — see VERIFICATION.
- **Firefox / Safari**: designed to work with the WASM fallback where OPFS +
  Web Locks + service workers are available, but they are **not covered by the
  test suite yet**; the in-app capability report states clearly what is missing
  and which features degrade.

## Offline behavior

- First load installs a service worker (shell precache) that serves that visit
  too; an update waits for all tabs to close instead of seizing a live session.
- “Offline ready” is only reported after a validated offline boot, and requires
  the required asset set (≈ 125 MiB on the WASM path: model + runtime + python
  - shell) in the cache. Project data is never deleted by cache operations.
- A full warm → offline journey (import, synthesize, generate, export, resume)
  is covered by the end-to-end suite.

## Storage implications

- **IndexedDB** (`pandrator`): projects, sources, chapters, segments, takes,
  selections, jobs, exports, settings.
- **OPFS**: take audio blobs.
- **Cache Storage**: model/runtime asset cache (independently removable).
- Budget: roughly one PCM copy of generated audio plus book text; quota
  shortfalls produce explicit plan/download errors instead of silent failures.
- **More ways to save → Backup (ZIP)** keeps the book with its recordings. Choosing
  that file on the empty page restores it.

## Privacy and security

- Everything runs locally in the page: books, text, audio and settings never
  leave the device. There is no telemetry and no third-party runtime request —
  the e2e suite fails if any cross-origin request is attempted.
- No server component exists to talk to (`/api` is asserted absent).
- Remote content is only the staged, hash-verified model/runtime files fetched
  from the deployment's own origin during the first run.

## Accessibility

- The whole workflow is operable from the keyboard; controls are native
  buttons/selects/inputs with visible `:focus-visible` outlines.
- Labeled controls, `aria-live` status regions, `role="progressbar"` during
  generation, `aria-pressed` on play controls, and plain-language
  pause/resume/interrupt messages (M07.6; keyboard navigation is covered by an
  e2e test).

## Tests

Install the independent audio decoder with `python -m pip install -r tests/requirements.txt`.
Set `PYTHON` to that interpreter when using a virtual environment. Build before
running browser tests; see [current verification](MAINTENANCE.md).

| Command                          | What it covers                                                                                                 |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `npm run check` / `npm run lint` | types + style                                                                                                  |
| `npm run test`                   | unit + Pyodide (wasm) + integration (pipeline, takes, generation, export)                                      |
| `npm run test:e2e`               | production build in Chromium: import, listening, recording, saving, offline, multi-tab, subpath, keyboard UX   |
| `npm run test:tts-real`          | real synthesis sanity (seconds of audio, diagnostics)                                                          |
| `npm run test:soak`              | sustained inference + synthetic export soak (env-gated)                                                        |
| `npm run test:realbook`          | full public-domain book: import → generation (auto-resume) → MP3 book + chapter files, incremental JSON report |

Fixtures: generated ordinary/large/UTF-8/no-chapter EPUB+TXT plus a real
Gutenberg EPUB under `tests/fixtures/real/`.

## Known limitations

- Audible-join verification of exports is structural in CI (frame mapping,
  duration bounds, determinism) — nobody listened to the files; spot listening
  of the real-book export is recorded in VERIFICATION if performed.
- The WebGPU path is qualified on Windows Edge / RTX 3070. Results on other
  GPU/driver stacks are not verified here.
- Firefox GPU synthesis is qualified on Windows / RTX 3070; Safari remains
  unqualified. Full workflow coverage is still broader on Chromium.
- Generation throughput is device-dependent: the qualification host (2-core ARM
  laptop, threaded WASM) runs ≈ 0.17× real time — a ~2.7 h audiobook takes
  ~16 h of wall clock.
- Closing the tab stops generation; progress is durable and the run resumes
  (takes are skipped) when reopened.
- Exports over ~2 h of audio depend on in-page encode memory (long
  synthetic encode soak evidence is in VERIFICATION). M4B chapter
  insertion keeps only the sealed moov tail in memory.

## Limitations and known gaps

- **WebGPU is capability-detected but not hardware-qualified here.** The
  reference test host has no GPU; every qualified run used the WASM/q8
  backend (measured ≈0.17× real time on 2 cores — a slow dual-core laptop
  is slower still). Real-hardware WebGPU speed/quality remains an open
  release gate.
- **Audible quality is a human check.** Exports are verified structurally
  (independent decode, take order, duration/level bounds); nobody listens
  to joins automatically.
- **Input/output scope:** EPUB, UTF-8 TXT, pasted text, text-native PDF,
  HTML, Markdown, FB2, DOCX, ODT → MP3, WAV, M4B, M4A, TXT narration export,
  and narration-timed SRT cues. Scanned PDF/OCR and MOBI are out of scope
  (expansion backlog `M12`). Transcription/subtitle _editing_ (M12.5) stays
  out — the SRT is derived cue timing, not a new inference layer.
- **Firefox and Safari are not in the tested matrix.** The capability report
  states what is missing instead of failing silently.
- **Site data can always be deleted by the browser/OS.** "Persistent
  storage" is a request, not a guarantee; takes, projects, and the staged
  model all live in origin storage.
- **Generation is single-owner by design** (one tab). Kokoro speaks one passage
  at a time per worker, and so does Phonon; Supertonic speaks up to four per GPU pass.
- **Only English voices** are validated; other languages need
  phonemizer/segmentation validation per language (M12 backlog).

## Licenses and attribution

Runtime license texts are shipped in the build at
`dist/models/kokoro/MANIFEST.json` → `licenses[]` (also served as static
`MANIFEST.json` next to the assets) and in a human-readable
`THIRD-PARTY-NOTICES.txt` at the site root.

| Component                                | Version / pin                                   | License                                                                      |
| ---------------------------------------- | ----------------------------------------------- | ---------------------------------------------------------------------------- |
| Kokoro-82M ONNX weights + voices         | HF `hexgrad/Kokoro-82M-v1.1-zh` rev `1939ad2a…` | Apache-2.0                                                                   |
| Supertonic 3 ONNX weights + voices       | HF `Supertone/supertonic-3` rev `3cadd1ee…`     | BigScience OpenRAIL-M (use restrictions; text shipped with the files)        |
| Phonon 31M weights + voices              | HF `gradium/phonon-31m-en` rev `92741c5b…`      | Apache-2.0                                                                   |
| phonon-tts (staged, not bundled)         | 0.10.2                                          | MIT OR Apache-2.0                                                            |
| kokoro-js                                | 1.2.1                                           | Apache-2.0 (bundles phonemizer/espeak NG-derived data: **GPL-3.0-or-later**) |
| espeak NG (via bundled phonemizer data)  | —                                               | GPL-3.0-or-later                                                             |
| @huggingface/transformers (tokenizer)    | 3.8.1 (dev/staged)                              | Apache-2.0                                                                   |
| onnxruntime-web (pinned dev build)       | ORT `1.23.2`-era build                          | MIT                                                                          |
| pyodide                                  | 314.0.7                                         | MPL-2.0                                                                      |
| @mediabunny/mp3-encoder (LAME)           | 1.60.0                                          | MPL-2.0 (contains LAME: LGPL-2.0-or-later)                                   |
| mediabunny, @mediabunny/aac-encoder      | 1.60.0                                          | MPL-2.0 (the encoder contains FFmpeg: LGPL-2.1-or-later)                     |
| idb                                      | 8.0.3                                           | ISC                                                                          |
| Playwright / Vite / Svelte (dev tooling) | —                                               | Apache-2.0 / MIT / MIT                                                       |

Books you import are your own responsibility; the default qualification fixture
is a Project Gutenberg public-domain text (#215, _The Call of the Wild_).

## Whole-book Firefox qualification

Use short fixtures for routine validation. Run the full-book qualification and
long export soak only when explicitly requested.

Build once, then run on the machine that provides Firefox GPU access:

```sh
FIREFOX_EXECUTABLE=/path/to/firefox FIREFOX_BOOK_OUTPUT=/path/to/evidence npm run test:firefox-book
```

On Windows, set those environment variables in PowerShell and run the script with
native Windows Node. The default input is the complete local public-domain
_Dr. Jekyll and Mr. Hyde_ EPUB. The isolated browser profile is preserved and its
path recorded in `report.json`; `FIREFOX_BOOK_PROFILE` can reopen that test profile.
The run records on WebGPU, closes/reopens the tab,
checks saved take identities, resumes, and exports WAV, MP3 and chapter MP3s.
It refuses CPU fallback and writes measurements incrementally. Do not rebuild
`dist` during the run.

The report records generation, resume, exports and process working set. It does
not certify subjective listening quality. The separate opt-in long export check
includes both JS heap and typed-array memory:

```sh
EXPORT_SOAK=1 npx vitest run --config vitest.integration.config.ts tests/integration/export-soak.test.ts
```

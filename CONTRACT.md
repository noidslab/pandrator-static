# Text adapter contract — version 1

Owned and maintained by this standalone project. Pandrator has no obligation to
implement, version, test, or preserve this interface. This is a local Python
adapter loaded through Pyodide, not a server API or a dependency on a running
Pandrator installation.

## Boundary

The browser calls `pandrator.browser_core.api` from the archive produced from
`python/`. The `pandrator` namespace is retained for canonical internal imports
and provenance; this snapshot is not installed into desktop Pandrator.

- `package_info()` returns `coreVersion: "1"` plus diagnostic module, file,
  and Python-version strings.
- `extract_epub(data: bytes, remove_footnotes=False, filter_citations=True)`
  extracts EPUB narration. Flags are keyword arguments.
- `extract_text(data: bytes, file_name="")` decodes plain text or supported
  markup/document formats. `file_name` is a keyword argument used for format
  detection. PDF extraction is performed in JavaScript before this call.
- `segment_text(text: str, options=None)` accepts `language` (default `en`)
  and optional `maxSentenceLength`. It returns ordered chapters and segments.

Extraction results contain `ok` (boolean), `errorType` (string or null), `text`,
`category`, `errorCode` (string or null), `message`, and `probe` (object).
An invalid or unsupported document returns `ok: false` with error information;
wrong argument types may raise. Diagnostic wording and probe extensions are not
stable. Successful text preserves paragraph structure and chapter markers.

Segmentation results contain:

- `chapters`: entries with integer `ordinal` and string `title`.
- `segments`: entries with integer `chapter`, string `text`, and
  `boundary_after` equal to `none`, `paragraph`, or `chapter`.
- `budget`: `mode`, `profile`, `reason` strings and positive integer
  `target_chars` and `cap_chars`.
- `stats`: integer `chars`, `segments`, and `chapters` counts.

Results must be JSON-serializable. The adapter uses local standard-library text
processing, without native services, network access, subprocesses, or model
inference. Source algorithms can change behind the adapter. Small fixtures check
behavior and CPython/Pyodide parity; they do not freeze upstream internals.

## Updating the snapshot

`python/UPSTREAM.json` records the upstream commit and original source digests.
Updates are deliberate source imports owned by this project, never automatic
tracking of Pandrator main. Review the upstream diff, copy only needed portable
sources, adapt `python/pandrator/browser_core/api.py`, and update provenance for
the imported files. Preserve the MIT license and record local changes in the
commit description. Do not overwrite local adapter changes blindly.

Run `npm run pack-python`, `npm run test:contract`, `npm run test:wasm`, and
`npm run build`. If these fail after an upstream change, fix this project's
adapter or defer the update; no upstream fix or release is required.

Breaking changes to the interface above require a new `PACKAGE_CORE_VERSION`
and coordinated updates to the worker, TypeScript types, and contract tests in
this repository. Additive diagnostics and internal fixes do not. This version
is independent of Pandrator's version.

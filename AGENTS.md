# Standalone static audiobook app

This is independent of the Pandrator checkout. The original checkout is preserved in
`native-pandrator/`, with its own Git repository. Do not modify or scan that
folder when working on the static app; it is excluded from Git and lint. Preserve unrelated working-tree changes.

- App source is in `src/`; the local portable Python snapshot is in `python/`.
- This project owns `CONTRACT.md` and compatibility with upstream snapshots.
- After Python edits: `npm run pack-python`, `npm run test:contract`,
  `npm run test:wasm`, then `npm run build`.
- Use focused checks. Full books, long soaks, and hardware runs are opt-in.
- Build before Playwright; it serves `dist/`. Never rebuild during browser tests.
- Keep ONNX JS/WASM versions aligned; do not patch minified vendor bundles.
- Graphify is opt-in only. Use source inspection and rg normally.

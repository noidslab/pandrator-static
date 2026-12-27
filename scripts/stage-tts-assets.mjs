/**
 * stage-tts-assets.mjs — stage the pinned Kokoro TTS assets for a fully
 * local, offline-capable static build (M03.2, M09.4, M10.10).
 *
 * Sources (all first-party or installed npm packages; no third-party CDN at
 * runtime):
 *   - Hugging Face `onnx-community/Kokoro-82M-v1.0-ONNX` pinned to an
 *     immutable revision: config, tokenizer, ONNX weights (variants below).
 *     The FP32 weights ship in the compact form built by compact-model.mjs;
 *     both the upstream file and the result are pinned by digest.
 *   - Voice packs copied from the installed kokoro-js package (the same
 *     bytes its Node loader reads from disk).
 *   - ONNX Runtime Web binaries copied from the installed onnxruntime-web
 *     package, so runtime glue matches the bundled ORT version exactly.
 *
 * Downloads land in `<file>.part` and are renamed only after the SHA-256
 * matches the manifest, so an interrupted download can never count as a
 * complete model (M09.4).
 *
 * Usage:
 *   node scripts/stage-tts-assets.mjs                    # stage all variants
 *   node scripts/stage-tts-assets.mjs --variants q8      # lean local build
 *   node scripts/stage-tts-assets.mjs --check            # verify staged set
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { compactModel } from './compact-model.mjs';

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(WEB_ROOT, 'public', 'models', 'kokoro');
const MANIFEST_PATH = path.join(OUT_DIR, 'MANIFEST.json');

const MODEL_LOCK = JSON.parse(
  readFileSync(new URL('./kokoro-assets.lock.json', import.meta.url), 'utf8')
);
const MODEL_REPO = MODEL_LOCK.modelRepo;
const MODEL_REVISION = MODEL_LOCK.revision;

const KOKORO_PKG = JSON.parse(
  readFileSync(path.join(WEB_ROOT, 'node_modules', 'kokoro-js', 'package.json'), 'utf8')
);
const ORT_PKG = JSON.parse(
  readFileSync(path.join(WEB_ROOT, 'node_modules', 'onnxruntime-web', 'package.json'), 'utf8')
);
const TRANSFORMERS_PKG = JSON.parse(
  readFileSync(
    path.join(WEB_ROOT, 'node_modules', '@huggingface', 'transformers', 'package.json'),
    'utf8'
  )
);

// The public Transformers.js build imports this installed ORT package. Stage
// binaries from that exact build, never from a separately bundled runtime.
const APP_PKG = JSON.parse(readFileSync(path.join(WEB_ROOT, 'package.json'), 'utf8'));
if (APP_PKG.dependencies['onnxruntime-web'] !== ORT_PKG.version) {
  throw new Error('Pinned ONNX Runtime and staged binary versions do not match');
}

const HF = (file) => `https://huggingface.co/${MODEL_REPO}/resolve/${MODEL_REVISION}/${file}`;

/**
 * Weight files per variant (weights only; shared files always stage). `from`
 * names the pinned upstream file that a derived file is built from.
 */
const VARIANTS = {
  q8: [{ path: 'onnx/model_quantized.onnx', url: HF('onnx/model_quantized.onnx') }],
  fp32: [{ path: 'onnx/model_compact.onnx', url: HF('onnx/model.onnx'), from: 'onnx/model.onnx' }]
};

const SHARED_REMOTE = ['config.json', 'tokenizer.json', 'tokenizer_config.json'].map((file) => ({
  path: file,
  url: HF(file)
}));

/** Local copies come from installed packages so versions cannot drift. */
const VOICE_FILES = [
  'af_heart.bin',
  'af_bella.bin',
  'af_nicole.bin',
  'af_jessica.bin',
  'af_kore.bin',
  'af_sarah.bin',
  'af_nova.bin',
  'af_alloy.bin',
  'am_michael.bin',
  'am_fenrir.bin',
  'am_adam.bin',
  'bf_emma.bin',
  'bf_isabella.bin',
  'bf_alice.bin',
  'bm_daniel.bin',
  'bm_fable.bin'
].map((name) => ({
  path: `voices/${name}`,
  source: `node_modules/kokoro-js/voices/${name}`
}));

const ORT_FILES = [
  'ort-wasm-simd-threaded.asyncify.wasm',
  'ort-wasm-simd-threaded.asyncify.mjs'
].map((name) => ({
  path: `ort/${name}`,
  source: `node_modules/onnxruntime-web/dist/${name}`
}));

const LICENSE_NOTICES = [
  `${MODEL_REPO}: Apache-2.0 (model weights, pinned revision ${MODEL_REVISION}; ` +
    'model_compact.onnx is modified: decoder weights are stored at half precision)',
  `kokoro-js ${KOKORO_PKG.version}: Apache-2.0`,
  `phonemizer/espeak NG data (bundled in kokoro-js): GPL-3.0-or-later`,
  `@huggingface/transformers ${TRANSFORMERS_PKG.version}: Apache-2.0`,
  `onnxruntime-web ${ORT_PKG.version}: MIT`
];

function fail(message) {
  console.error(`stage-tts-assets: ${message}`);
  process.exit(1);
}

function log(message) {
  console.log(`stage-tts-assets: ${message}`);
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

async function download(url) {
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} for ${url}`);
  }
  return new Uint8Array(await response.arrayBuffer());
}

function parseArgs(argv) {
  const options = { check: false, variants: ['q8', 'fp32'] };
  for (const arg of argv) {
    if (arg === '--check') {
      options.check = true;
    } else if (arg.startsWith('--variants=')) {
      options.variants = arg
        .slice('--variants='.length)
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean);
    } else {
      fail(`unknown argument: ${arg}`);
    }
  }
  for (const variant of options.variants) {
    if (!(variant in VARIANTS)) {
      fail(`unknown variant: ${variant} (expected ${Object.keys(VARIANTS).join(', ')})`);
    }
  }
  return options;
}

function collectEntries(variants) {
  const entries = [
    ...SHARED_REMOTE.map((entry) => ({ ...entry, download: true })),
    ...variants.flatMap((variant) =>
      VARIANTS[variant].map((entry) => ({ ...entry, download: true, variant }))
    ),
    ...VOICE_FILES.map((entry) => ({ ...entry, download: false })),
    ...ORT_FILES.map((entry) => ({ ...entry, download: false }))
  ];
  return entries;
}

function ensureParent(filePath) {
  mkdirSync(path.dirname(filePath), { recursive: true });
}

function stageLocal(entry, targetPath) {
  const sourcePath = path.join(WEB_ROOT, entry.source);
  if (!existsSync(sourcePath)) {
    fail(`missing package file ${entry.source}; run npm install`);
  }
  const bytes = readFileSync(sourcePath);
  const digest = sha256(bytes);
  if (existsSync(targetPath)) {
    const current = sha256(readFileSync(targetPath));
    if (current === digest) {
      return { bytes: bytes.length, sha256: digest, reuse: true };
    }
  }
  const part = `${targetPath}.part`;
  writeFileSync(part, bytes);
  renameSync(part, targetPath);
  return { bytes: bytes.length, sha256: digest, reuse: false };
}

function matchesPinnedRemote(entry, bytes, name = entry.path) {
  const pinned = MODEL_LOCK.files[name];
  if (!pinned) fail(`remote asset has no pinned digest: ${name}`);
  return bytes.length === pinned.bytes && sha256(bytes) === pinned.sha256;
}

async function stageRemote(entry, targetPath) {
  const part = `${targetPath}.part`;
  if (existsSync(targetPath)) {
    const bytes = readFileSync(targetPath);
    if (matchesPinnedRemote(entry, bytes)) {
      return { bytes: bytes.length, sha256: sha256(bytes), reuse: true };
    }
    log(`replacing damaged staged asset: ${entry.path}`);
  }
  const upstream = entry.from ?? entry.path;
  // An upstream file staged by an earlier version saves the download.
  const earlier = path.join(OUT_DIR, upstream);
  let bytes = entry.from && existsSync(earlier) ? readFileSync(earlier) : null;
  if (!bytes || !matchesPinnedRemote(entry, bytes, upstream)) {
    log(`downloading ${upstream} from ${MODEL_REPO}@${MODEL_REVISION.slice(0, 12)}…`);
    bytes = await download(entry.url);
    if (!matchesPinnedRemote(entry, bytes, upstream))
      fail(`download does not match pinned digest: ${upstream}`);
  }
  if (entry.from) {
    log(`building ${entry.path} from ${upstream}…`);
    bytes = compactModel(bytes);
    if (!matchesPinnedRemote(entry, bytes)) fail(`built asset differs from pin: ${entry.path}`);
  }
  const digest = sha256(bytes);
  writeFileSync(part, bytes);
  renameSync(part, targetPath);
  return { bytes: bytes.length, sha256: digest, reuse: false };
}

function writeManifest(variants, staged) {
  const manifest = {
    modelRepo: MODEL_REPO,
    revision: MODEL_REVISION,
    kokoroJs: KOKORO_PKG.version,
    transformers: TRANSFORMERS_PKG.version,
    onnxruntimeWeb: ORT_PKG.version,
    variants,
    licenses: LICENSE_NOTICES,
    files: staged
      .map((entry) => ({
        path: entry.path,
        bytes: entry.bytes,
        sha256: entry.sha256,
        source: entry.download
          ? HF(MODEL_LOCK.files[entry.path].derivedFrom ?? entry.path)
          : `npm:${entry.path.startsWith('voices/') ? 'kokoro-js' : 'onnxruntime-web'}`
      }))
      .sort((a, b) => a.path.localeCompare(b.path))
  };
  const part = `${MANIFEST_PATH}.part`;
  writeFileSync(part, `${JSON.stringify(manifest, null, 2)}\n`);
  renameSync(part, MANIFEST_PATH);
  return manifest;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const entries = collectEntries(options.variants);

  if (options.check) {
    if (!existsSync(MANIFEST_PATH)) {
      fail('MANIFEST.json missing — run without --check to stage');
    }
    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));
    if (
      manifest.onnxruntimeWeb !== ORT_PKG.version ||
      manifest.transformers !== TRANSFORMERS_PKG.version ||
      manifest.kokoroJs !== KOKORO_PKG.version
    ) {
      fail('staged runtime versions differ from installed dependencies; re-run staging');
    }
    for (const file of manifest.files) {
      const filePath = path.join(OUT_DIR, file.path);
      if (!existsSync(filePath)) {
        fail(`staged file missing: ${file.path}`);
      }
      const bytes = readFileSync(filePath);
      if (bytes.length !== file.bytes) {
        fail(`size drift for ${file.path}: ${bytes.length} != ${file.bytes}`);
      }
      const remote = entries.find((entry) => entry.path === file.path && entry.url);
      if (remote && !matchesPinnedRemote(remote, bytes)) {
        fail(`staged asset differs from pinned upstream digest: ${file.path}`);
      }
      if (sha256(bytes) !== file.sha256) {
        fail(`hash drift for ${file.path}`);
      }
    }
    for (const entry of entries.filter((entry) => entry.source)) {
      const expected = sha256(readFileSync(path.join(WEB_ROOT, entry.source)));
      if (manifest.files.find((file) => file.path === entry.path)?.sha256 !== expected) {
        fail(`staged bytes differ from installed dependency: ${entry.path}`);
      }
    }
    for (const unexpected of entries) {
      if (!manifest.files.some((file) => file.path === unexpected.path)) {
        fail(`manifest lacks requested entry ${unexpected.path}; re-run staging`);
      }
    }
    log(`check passed — ${manifest.files.length} files verified against manifest`);
    return;
  }

  const staged = [];
  for (const entry of entries) {
    const targetPath = path.join(OUT_DIR, entry.path);
    ensureParent(targetPath);
    const outcome = entry.download
      ? await stageRemote(entry, targetPath)
      : stageLocal(entry, targetPath);
    if (!outcome.reuse) {
      log(`staged ${entry.path} (${(outcome.bytes / 1e6).toFixed(1)} MB)`);
    }
    staged.push({ path: entry.path, ...outcome, download: Boolean(entry.download) });
  }
  const manifest = writeManifest(options.variants, staged);
  log(
    `done — ${manifest.files.length} files, ` +
      `${(manifest.files.reduce((sum, file) => sum + file.bytes, 0) / 1e6).toFixed(1)} MB total`
  );
}

main().catch((error) => {
  fail(error instanceof Error ? error.message : String(error));
});

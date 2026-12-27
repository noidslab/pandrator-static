#!/usr/bin/env node
/**
 * stage-runtime-assets.mjs (M02.5)
 *
 * Stages the pinned Pyodide interpreter runtime as explicit static assets
 * under public/runtime/ with a SHA-256 manifest. The application never
 * reaches a CDN for its interpreter (offline requirement M09.8).
 *
 * Usage:
 *   node scripts/stage-runtime-assets.mjs           # stage
 *   node scripts/stage-runtime-assets.mjs --check   # verify staged bytes
 */
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEB_BROWSER_ROOT = path.resolve(SCRIPT_DIR, '..');
const PKG = JSON.parse(readFileSync(path.join(WEB_BROWSER_ROOT, 'package.json'), 'utf8'));
const PYODIDE_VERSION = PKG.dependencies['pyodide'];
if (!PYODIDE_VERSION) {
  console.error('stage-runtime-assets: pyodide is not pinned in package.json');
  process.exit(1);
}

const SRC_DIR = path.join(WEB_BROWSER_ROOT, 'node_modules', 'pyodide');
const OUT_DIR = path.join(WEB_BROWSER_ROOT, 'public', 'runtime');

// The interpreter runtime only: loader, asm module, wasm binary, stdlib, lock.
const RUNTIME_FILES = [
  'pyodide.mjs',
  'pyodide.asm.mjs',
  'pyodide.asm.wasm',
  'python_stdlib.zip',
  'pyodide-lock.json'
];

const checkOnly = process.argv.includes('--check');

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function buildManifest() {
  return {
    component: 'pyodide-runtime',
    version: PYODIDE_VERSION,
    files: RUNTIME_FILES.map((name) => {
      const buffer = readFileSync(path.join(SRC_DIR, name));
      return { path: name, sha256: sha256(buffer), bytes: buffer.length };
    })
  };
}

function fail(message) {
  console.error(`stage-runtime-assets: ${message}`);
  process.exit(1);
}

if (!existsSync(SRC_DIR)) {
  fail(`pyodide package not installed at ${SRC_DIR}; run npm ci first`);
}
const installed = JSON.parse(readFileSync(path.join(SRC_DIR, 'package.json'), 'utf8'));
if (installed.version !== PYODIDE_VERSION) {
  fail(`installed pyodide ${installed.version} != pinned ${PYODIDE_VERSION}`);
}

const manifest = buildManifest();
const manifestPath = path.join(OUT_DIR, 'MANIFEST.json');

if (checkOnly) {
  if (!existsSync(manifestPath)) {
    fail('public/runtime/ not staged; run assets:prepare first');
  }
  const onDisk = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (JSON.stringify(onDisk) !== JSON.stringify(manifest)) {
    fail('staged runtime drifted from the pinned package');
  }
  for (const file of manifest.files) {
    const target = path.join(OUT_DIR, file.path);
    if (!existsSync(target)) {
      fail(`missing staged file ${file.path}`);
    }
    if (sha256(readFileSync(target)) !== file.sha256) {
      fail(`hash mismatch for staged file ${file.path}`);
    }
  }
  const extra = readdirSync(OUT_DIR).filter(
    (name) => name !== 'MANIFEST.json' && !RUNTIME_FILES.includes(name)
  );
  if (extra.length > 0) {
    fail(`unexpected staged files: ${extra.join(', ')}`);
  }
  console.log(`stage-runtime-assets: check passed (pyodide ${PYODIDE_VERSION})`);
  process.exit(0);
}

rmSync(OUT_DIR, { recursive: true, force: true });
mkdirSync(OUT_DIR, { recursive: true });
for (const name of RUNTIME_FILES) {
  copyFileSync(path.join(SRC_DIR, name), path.join(OUT_DIR, name));
}
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
const total = manifest.files.reduce((sum, file) => sum + file.bytes, 0);
console.log(
  `stage-runtime-assets: staged pyodide ${PYODIDE_VERSION} (${(total / 1024 / 1024).toFixed(1)} MiB) -> public/runtime/`
);

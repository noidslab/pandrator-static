/**
 * stage-phonon-assets.mjs — stage the pinned Phonon 31M voices next to Kokoro.
 * Model and voices come unmodified from immutable Hugging Face revisions; the
 * runtime is the makers' own npm package, copied unmodified from node_modules.
 * Every file must match scripts/phonon-assets.lock.json before it is renamed
 * into place.
 *
 * The runtime is served as separate files instead of being bundled: its worker
 * and WebAssembly (11 MB) would otherwise join the app shell that every visitor
 * downloads, whether or not they use these voices.
 *
 * Usage:
 *   node scripts/stage-phonon-assets.mjs           # copy or download what is missing
 *   node scripts/stage-phonon-assets.mjs --check   # verify the staged set
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const OUT_DIR = fileURLToPath(new URL('../public/models/phonon/', import.meta.url));
const PACKAGE_DIR = fileURLToPath(new URL('../node_modules/phonon-tts/', import.meta.url));
const LOCK = JSON.parse(
  readFileSync(new URL('./phonon-assets.lock.json', import.meta.url), 'utf8')
);
const FILES = Object.entries(LOCK.files).map(([name, pin]) => ({ path: name, ...pin }));
const HUB = 'https://huggingface.co';
const SOURCES = {
  model: (from) => `${HUB}/${LOCK.modelRepo}/resolve/${LOCK.revision}/${from}`,
  voices: (from) => `${HUB}/${LOCK.voicesRepo}/resolve/${LOCK.voicesRevision}/${from}`,
  npm: (from) => `npm:${LOCK.runtime}/${from}`
};
const source = (file) => SOURCES[file.repo](file.from);

const MANIFEST = {
  modelRepo: LOCK.modelRepo,
  revision: LOCK.revision,
  variants: ['q8'],
  licenses: [
    `${LOCK.modelRepo} and ${LOCK.voicesRepo}: Apache-2.0, by Gradium (unmodified). ` +
      'Phonon builds on Pocket TTS and the Mimi codec by Kyutai.',
    `${LOCK.runtime}: MIT OR Apache-2.0, by Gradium (unmodified). ` +
      'Licences of its own components are in THIRD-PARTY-LICENSES.md.'
  ],
  files: FILES.map((file) => ({
    path: file.path,
    bytes: file.bytes,
    sha256: file.sha256,
    source: source(file)
  })).sort((a, b) => a.path.localeCompare(b.path))
};
const MANIFEST_TEXT = `${JSON.stringify(MANIFEST, null, 2)}\n`;

const matches = (file, bytes) =>
  bytes.length === file.bytes && createHash('sha256').update(bytes).digest('hex') === file.sha256;

function publish(name, bytes) {
  const target = path.join(OUT_DIR, name);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(`${target}.part`, bytes);
  renameSync(`${target}.part`, target);
}

function staged(file) {
  const target = path.join(OUT_DIR, file.path);
  return existsSync(target) && matches(file, readFileSync(target));
}

async function read(file) {
  if (file.repo === 'npm') return readFileSync(path.join(PACKAGE_DIR, file.from));
  console.log(`stage-phonon-assets: downloading ${file.path}…`);
  const response = await fetch(source(file));
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${file.from}`);
  return new Uint8Array(await response.arrayBuffer());
}

async function stage(file) {
  if (staged(file)) return;
  const bytes = await read(file);
  if (!matches(file, bytes)) throw new Error(`does not match pinned digest: ${file.path}`);
  publish(file.path, bytes);
}

try {
  if (process.argv.includes('--check')) {
    const bad = FILES.filter((file) => !staged(file)).map((file) => file.path);
    if (bad.length) throw new Error(`missing or damaged: ${bad.join(', ')}`);
    const manifest = path.join(OUT_DIR, 'MANIFEST.json');
    if (!existsSync(manifest) || readFileSync(manifest, 'utf8') !== MANIFEST_TEXT)
      throw new Error('MANIFEST.json is missing or out of date — re-run staging');
  } else {
    for (const file of FILES) await stage(file);
    publish('MANIFEST.json', MANIFEST_TEXT);
  }
  const total = FILES.reduce((sum, file) => sum + file.bytes, 0) / 1e6;
  console.log(`stage-phonon-assets: ${FILES.length} files verified, ${total.toFixed(1)} MB`);
} catch (error) {
  console.error(`stage-phonon-assets: ${error instanceof Error ? error.message : error}`);
  process.exit(1);
}

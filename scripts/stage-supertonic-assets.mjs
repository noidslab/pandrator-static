/**
 * stage-supertonic-assets.mjs — stage the pinned Supertonic 3 voices next to
 * Kokoro. Every file comes unmodified from one immutable Hugging Face revision
 * and must match scripts/supertonic-assets.lock.json before it is renamed into
 * place. ONNX Runtime is not staged again; both engines share Kokoro's copy.
 *
 * The weights are under the OpenRAIL-M licence, which requires passing on the
 * licence text and its use restrictions. LICENSE.txt is therefore part of the
 * staged set, and the app links to it wherever these voices can be chosen.
 *
 * Usage:
 *   node scripts/stage-supertonic-assets.mjs           # download what is missing
 *   node scripts/stage-supertonic-assets.mjs --check   # verify the staged set
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const OUT_DIR = fileURLToPath(new URL('../public/models/supertonic/', import.meta.url));
const LOCK = JSON.parse(
  readFileSync(new URL('./supertonic-assets.lock.json', import.meta.url), 'utf8')
);
const FILES = Object.entries(LOCK.files).map(([name, pin]) => ({ path: name, ...pin }));
const url = (file) =>
  `https://huggingface.co/${LOCK.modelRepo}/resolve/${LOCK.revision}/${file.from}`;

const MANIFEST = {
  modelRepo: LOCK.modelRepo,
  revision: LOCK.revision,
  variants: ['fp32'],
  licenses: [
    `${LOCK.modelRepo}: BigScience OpenRAIL-M (weights and voice styles, unmodified). ` +
      'Use is subject to the restrictions in Attachment A of LICENSE.txt.',
    'Supertonic reference code (call sequence and text clean-up): MIT, Copyright (c) Supertone Inc.'
  ],
  files: FILES.map((file) => ({
    path: file.path,
    bytes: file.bytes,
    sha256: file.sha256,
    source: url(file)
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

async function stage(file) {
  if (staged(file)) return;
  console.log(`stage-supertonic-assets: downloading ${file.path}…`);
  const response = await fetch(url(file));
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${file.from}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (!matches(file, bytes)) throw new Error(`download does not match pinned digest: ${file.path}`);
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
  console.log(`stage-supertonic-assets: ${FILES.length} files verified, ${total.toFixed(1)} MB`);
} catch (error) {
  console.error(`stage-supertonic-assets: ${error instanceof Error ? error.message : error}`);
  process.exit(1);
}

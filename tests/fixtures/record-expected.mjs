#!/usr/bin/env node
/**
 * record-expected.mjs — freeze fixture extraction expectations (M02.8).
 *
 * Runs the NATIVE entry point (tests/wasm/native_runner.py, which uses the
 * generated pandrator.browser_core package) over each generated fixture and
 * writes tests/fixtures/expected/<name>.json.
 *
 * Review the diff before committing: these files define the parity contract
 * for native Python, Pyodide, and the browser worker.
 *
 * Usage: node tests/fixtures/record-expected.mjs
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const FIXTURE_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEB_BROWSER_ROOT = path.resolve(FIXTURE_DIR, '..', '..');
const GENERATED_DIR = path.join(FIXTURE_DIR, 'generated');
const EXPECTED_DIR = path.join(FIXTURE_DIR, 'expected');
const RUNNER = path.join(WEB_BROWSER_ROOT, 'tests', 'wasm', 'native_runner.py');

mkdirSync(EXPECTED_DIR, { recursive: true });

const fixtures = readdirSync(GENERATED_DIR)
  .filter((name) => name.endsWith('.epub'))
  .sort();
if (fixtures.length === 0) {
  console.error('record-expected: no fixtures; run build-fixtures.mjs first');
  process.exit(1);
}

for (const name of fixtures) {
  const epubPath = path.join(GENERATED_DIR, name);
  const raw = execFileSync('python3', [RUNNER, epubPath], {
    cwd: WEB_BROWSER_ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  });
  const payload = JSON.parse(raw);
  if (payload.forbiddenModules.length > 0) {
    console.error(`record-expected: forbidden modules in ${name}: ${payload.forbiddenModules}`);
    process.exit(1);
  }
  const expected = {
    fixture: name,
    result: payload.result,
    forbiddenModules: payload.forbiddenModules
  };
  const outPath = path.join(EXPECTED_DIR, name.replace(/\.epub$/, '.json'));
  writeFileSync(outPath, `${JSON.stringify(expected, null, 2)}\n`);
  console.log(
    `record-expected: ${name} -> ${path.relative(WEB_BROWSER_ROOT, outPath)} (${payload.result.text.length} chars, ${payload.result.category})`
  );
}

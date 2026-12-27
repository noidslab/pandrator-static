import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPyodide, type PyodideInterface } from 'pyodide';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * M05.6 / M05.9 / M05.12 / M05.13: segmentation parity between native
 * CPython and Pyodide over the SAME packaged ``pandrator.browser_core``.
 *
 * The gate this proves: reviewed source text maps to ordered segments
 * without missing or duplicated words, every segment stays inside the
 * Kokoro character budget, and the browser path never touches the native
 * ProcessPoolExecutor stack (sequential only, M05.7).
 */

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PACKAGE_DIR = path.join(WEB_ROOT, 'public', 'python');
const EXPECTED_DIR = path.join(WEB_ROOT, 'tests', 'fixtures', 'expected');
const RUNNER = path.join(WEB_ROOT, 'tests', 'wasm', 'segment_runner.py');

interface SegmentPayload {
  result: {
    chapters: { ordinal: number; title: string }[];
    segments: { chapter: number; text: string; boundary_after: 'none' | 'paragraph' | 'chapter' }[];
    budget: { mode: string; profile: string; target_chars: number; cap_chars: number };
    stats: { chars: number; segments: number; chapters: number };
  };
  package: { coreVersion: string; pythonVersion: string; module: string };
  forbiddenModules: string[];
  processPoolModules: string[];
}

/**
 * M05.13 edge input: quoted dialogue, initials, abbreviations, numbers,
 * Unicode apostrophes, chapter markers and an unusually long sentence that
 * must split at safe boundaries without losing a word.
 */
const LONG_SENTENCE = Array.from(
  { length: 60 },
  (_, index) => `Clause ${index} keeps the pressure building`
).join(', ');
const EDGE_TEXT = [
  '[[Chapter]]Alpha',
  '',
  'Mr. Smith paused. "Hello there!" she said. J. R. R. Tolkien wrote it in 1954. Don’t stop.',
  '',
  'The total was 1,234.50 — paid in full, e.g. by card at 7:30 a.m. with 3.14 as a lucky figure.',
  '',
  '[[Chapter]]Beta',
  '',
  `It all started ${LONG_SENTENCE} and then it finally ended.`,
  '',
  'A short tail follows so the chapter boundary stays visible.'
].join('\n');

const FIXTURE_NAMES = readdirSync(EXPECTED_DIR)
  .filter((name) => name.endsWith('.json'))
  .map((name) => name.replace(/\.json$/, ''))
  .sort();

function fixtureText(name: string): string {
  const expected = JSON.parse(readFileSync(path.join(EXPECTED_DIR, `${name}.json`), 'utf8')) as {
    result: { text: string };
  };
  return expected.result.text;
}

function inputCases(): { name: string; text: string }[] {
  return [
    { name: 'edge-cases', text: EDGE_TEXT },
    ...FIXTURE_NAMES.map((name) => ({ name, text: fixtureText(name) }))
  ];
}

function writeTempText(dir: string, name: string, text: string): string {
  const file = path.join(dir, `${name}.txt`);
  writeFileSync(file, text, 'utf8');
  return file;
}

function runNative(file: string): SegmentPayload {
  const raw = execFileSync(process.env.PYTHON ?? 'python3', [RUNNER, file], {
    cwd: WEB_ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  });
  return JSON.parse(raw) as SegmentPayload;
}

/** Alphanumeric word tokens, punctuation-insensitive (M05.13 gate check). */
function alnumTokens(text: string): string[] {
  return text.match(/[\p{L}\p{N}]+/gu) ?? [];
}

function documentOrderTokens(payload: SegmentPayload['result']): string[] {
  const tokens: string[] = [];
  for (const chapter of payload.chapters) {
    tokens.push(...alnumTokens(chapter.title));
    for (const segment of payload.segments) {
      if (segment.chapter === chapter.ordinal) tokens.push(...alnumTokens(segment.text));
    }
  }
  return tokens;
}

function assertNoMissingWords(payload: SegmentPayload['result'], source: string): void {
  // The literal marker is structural, not narrative — everything else must
  // appear exactly once, in order (no missing, duplicated or reordered words).
  const expected = alnumTokens(source.replace(/\[\[Chapter\]\]/gu, ''));
  expect(documentOrderTokens(payload)).toEqual(expected);
}

describe('segmentation parity native == Pyodide (M05.6)', () => {
  let scratch: string;
  let coreVersion: string;

  beforeAll(() => {
    scratch = mkdtempSync(path.join(os.tmpdir(), 'pandrator-segment-'));
    coreVersion = (
      JSON.parse(readFileSync(path.join(PACKAGE_DIR, 'MANIFEST.json'), 'utf8')) as {
        coreVersion: string;
      }
    ).coreVersion;
  });

  it('native runs stay sequential and isolated (M05.7/M05.12)', () => {
    const manifest = JSON.parse(readFileSync(path.join(PACKAGE_DIR, 'MANIFEST.json'), 'utf8')) as {
      sources: { path: string }[];
    };
    // Static: the packaged source never references the process pool.
    for (const file of manifest.sources) {
      const source = readFileSync(path.resolve(PACKAGE_DIR, '../../python', file.path), 'utf8');
      expect(source, `${file.path} must not reference a process pool`).not.toMatch(
        /\bProcessPoolExecutor\s*\(|^\s*(?:from\s+concurrent\.futures|import\s+(?:concurrent\.futures|multiprocessing))/m
      );
    }

    for (const input of inputCases()) {
      const payload = runNative(writeTempText(scratch, input.name, input.text));
      expect(payload.forbiddenModules).toEqual([]);
      expect(payload.processPoolModules).toEqual([]);
      expect(payload.package.coreVersion).toBe(coreVersion);
      // M05.12: the >20k-char fixture (large-book, 44,712 chars) segments fine.
      expect(payload.result.stats.chars).toBe(input.text.length);
      expect(payload.result.segments.length).toBeGreaterThan(0);
    }
  });

  it('every segment stays inside the Kokoro character budget (M05.8/M05.9)', () => {
    for (const input of inputCases()) {
      const payload = runNative(writeTempText(scratch, `budget-${input.name}`, input.text));
      const { budget, segments } = payload.result;
      expect(budget.profile).toBe('kokoro');
      expect(budget.target_chars).toBe(216);
      expect(budget.cap_chars).toBe(240);
      for (const segment of segments) {
        expect(segment.text.length).toBeLessThanOrEqual(budget.cap_chars);
        expect(segment.text.trim()).toBe(segment.text);
      }
    }
  });

  it('source text maps to ordered segments without missing or duplicated words (gate)', () => {
    for (const input of inputCases()) {
      const payload = runNative(writeTempText(scratch, `words-${input.name}`, input.text));
      assertNoMissingWords(payload.result, input.text);
      const last = payload.result.segments[payload.result.segments.length - 1];
      expect(last.boundary_after).toBe('chapter');
    }
    // The M05.13 edge input keeps its chapter structure end to end.
    const edge = runNative(writeTempText(scratch, 'edge-structure', EDGE_TEXT));
    expect(edge.result.chapters.map((chapter) => chapter.title)).toEqual(['Alpha', 'Beta']);
  });

  it('native segmentation is deterministic', () => {
    const file = writeTempText(scratch, 'deterministic', EDGE_TEXT);
    expect(runNative(file)).toEqual(runNative(file));
  });

  afterAll(() => {
    rmSync(scratch, { recursive: true, force: true });
  });
});

describe('Pyodide segmentation reference (M05.6)', () => {
  let pyodide: PyodideInterface;
  let scratch: string;

  beforeAll(async () => {
    scratch = mkdtempSync(path.join(os.tmpdir(), 'pandrator-segment-py-'));
    pyodide = await loadPyodide({
      indexURL: `${fileURLToPath(new URL('../../node_modules/pyodide/', import.meta.url))}`
    });

    const manifest = JSON.parse(readFileSync(path.join(PACKAGE_DIR, 'MANIFEST.json'), 'utf8')) as {
      files: { path: string }[];
    };
    for (const file of manifest.files) {
      const bytes = readFileSync(path.join(PACKAGE_DIR, file.path));
      pyodide.unpackArchive(new Uint8Array(bytes), 'zip', { extractDir: '/opt/pandrator' });
    }

    pyodide.runPython(`
import json as _pjson
import sys as _psys
_psys.path.insert(0, "/opt/pandrator")
from pandrator.browser_core import api as _papi

def _pandrator_segment(text):
    return _pjson.dumps(_papi.segment_text(text, {"language": "en"}), ensure_ascii=False,
                        sort_keys=True, separators=(",", ":"))

def _pandrator_pool_modules():
    return _pjson.dumps(sorted(
        name for name in list(_psys.modules)
        if name.startswith(("concurrent.futures.process", "multiprocessing"))
    ))
`);
  });

  it('is isolated from native-only and pool modules after segmenting (M05.7)', () => {
    pyodide.runPython(`_pandrator_segment(${JSON.stringify(EDGE_TEXT)})`);
    const loaded = pyodide.runPython(
      'import json; json.dumps([n for n in list(__import__("sys").modules) if n.split(".")[0] in ("flask", "sqlalchemy", "litellm", "multiprocessing")])'
    );
    expect(JSON.parse(String(loaded)) as string[]).toEqual([]);
    const pool = pyodide.runPython('_pandrator_pool_modules()');
    expect(JSON.parse(String(pool)) as string[]).toEqual([]);
  });

  for (const input of inputCases()) {
    it(`${input.name}: Pyodide segmentation is byte-identical to native`, () => {
      const file = path.join(scratch, `py-${input.name}.txt`);
      writeFileSync(file, input.text, 'utf8');
      const native = runNative(file);
      const raw = pyodide.runPython(`_pandrator_segment(${JSON.stringify(input.text)})`);
      expect(typeof raw).toBe('string');
      const packaged = JSON.parse(String(raw)) as SegmentPayload['result'];
      expect(packaged).toEqual(native.result);
      assertNoMissingWords(packaged, input.text);
    });
  }

  afterAll(() => {
    rmSync(scratch, { recursive: true, force: true });
  });
});

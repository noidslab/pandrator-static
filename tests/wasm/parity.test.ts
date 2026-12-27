import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPyodide, type PyodideInterface } from 'pyodide';
import { beforeAll, describe, expect, it } from 'vitest';

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PACKAGE_DIR = path.join(WEB_ROOT, 'public', 'python');
const FIXTURES_DIR = path.join(WEB_ROOT, 'tests', 'fixtures', 'generated');
const EXPECTED_DIR = path.join(WEB_ROOT, 'tests', 'fixtures', 'expected');
const RUNNER = path.join(WEB_ROOT, 'tests', 'wasm', 'native_runner.py');

interface ExpectedFile {
  fixture: string;
  result: {
    ok: boolean;
    errorType: string | null;
    text: string;
    category: string;
    errorCode: string | null;
    message: string;
    probe: Record<string, unknown>;
  };
  forbiddenModules: string[];
}

interface NativeRun extends ExpectedFile {
  package: { coreVersion: string; pythonVersion: string; module: string };
}

const FIXTURE_NAMES = readdirSync(FIXTURES_DIR)
  .filter((name) => name.endsWith('.epub'))
  .map((name) => name.replace(/\.epub$/, ''))
  .sort();

function loadExpected(name: string): ExpectedFile {
  return JSON.parse(readFileSync(path.join(EXPECTED_DIR, `${name}.json`), 'utf8')) as ExpectedFile;
}

function runNative(name: string): NativeRun {
  const epubPath = path.join(FIXTURES_DIR, `${name}.epub`);
  const raw = execFileSync(process.env.PYTHON ?? 'python3', [RUNNER, epubPath], {
    cwd: WEB_ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  });
  return JSON.parse(raw) as NativeRun;
}

describe('native CPython reference (M02.9)', () => {
  for (const name of FIXTURE_NAMES) {
    it(`${name}: extraction matches committed expectations exactly`, () => {
      const expected = loadExpected(name);
      const actual = runNative(name);
      expect(actual.result).toEqual(expected.result);
      expect(actual.forbiddenModules).toEqual([]);
      expect(actual.package.coreVersion).toBe('1');
    });
  }

  it('refuses structurally broken input without raising', () => {
    const payload = runNativeBytes(Buffer.from('this is not a zip file'));
    expect(payload.result.ok).toBe(false);
    expect(payload.result.category).toBe('error');
    expect(payload.result.errorType).toBe('BadZipFile');
    expect(payload.result.message).not.toBe('');
  });
});

function runNativeBytes(data: Buffer): NativeRun {
  const scratch = path.join(os.tmpdir(), 'pandrator-broken-input.epub');
  writeFileSync(scratch, data);
  try {
    const raw = execFileSync(process.env.PYTHON ?? 'python3', [RUNNER, scratch], {
      cwd: WEB_ROOT,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024
    });
    return JSON.parse(raw) as NativeRun;
  } finally {
    rmSync(scratch, { force: true });
  }
}

describe('Pyodide reference (M02.9)', () => {
  let pyodide: PyodideInterface;

  beforeAll(async () => {
    // Vitest rewrites import.meta.url, so pyodide's default Node indexURL
    // resolves to a nonexistent src/js path — point it at the pinned package.
    pyodide = await loadPyodide({
      indexURL: `${fileURLToPath(new URL('../../node_modules/pyodide/', import.meta.url))}`
    });

    // Stage the same generated package the browser worker stages.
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

def _pandrator_extract(path, remove_footnotes, filter_citations):
    with open(path, "rb") as _pfh:
        _pdata = _pfh.read()
    return _pjson.dumps(_papi.extract_epub(
        _pdata,
        remove_footnotes=bool(remove_footnotes),
        filter_citations=bool(filter_citations),
    ), ensure_ascii=False)
`);
  });

  it('is isolated from native-only modules', () => {
    const loaded = pyodide.runPython(
      'import json; json.dumps([n for n in list(__import__("sys").modules) if n.split(".")[0] in ("flask", "sqlalchemy", "litellm")])'
    );
    expect(JSON.parse(String(loaded)) as string[]).toEqual([]);
  });

  for (const name of FIXTURE_NAMES) {
    it(`${name}: Pyodide extraction is byte-identical to native`, () => {
      const expected = loadExpected(name);
      const bytes = readFileSync(path.join(FIXTURES_DIR, `${name}.epub`));
      const scratch = `/tmp/${name}.epub`;
      pyodide.FS.writeFile(scratch, new Uint8Array(bytes));
      try {
        const json = pyodide.runPython(`_pandrator_extract(${JSON.stringify(scratch)}, 0, 1)`);
        expect(typeof json).toBe('string');
        const actual = JSON.parse(String(json)) as ExpectedFile['result'];
        expect(actual).toEqual(expected.result);
      } finally {
        pyodide.FS.unlink(scratch);
      }
    });
  }
});

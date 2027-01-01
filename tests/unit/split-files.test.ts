import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { splitLargeFiles } from '../../scripts/split-large-files.mjs';
import {
  deliveredFiles,
  filesBelow,
  parseManifestFiles
} from '../../src/lib/assets/manifest-files';
import { serveSplitFiles } from '../../src/lib/assets/split-files';

const ROOT = 'https://site.test/books/';
const realFetch = globalThis.fetch;
const folder = mkdtempSync(join(tmpdir(), 'split-files-'));
const whole = Uint8Array.from({ length: 250 }, (_, index) => index);
const requested: string[] = [];
let broken: 'missing' | 'short' | null = null;

/** The built folder, served as it is. */
const server = async (input: RequestInfo | URL): Promise<Response> => {
  const path = String(input).slice(ROOT.length + 'models/'.length);
  requested.push(path);
  if (path.endsWith('.part01') && broken === 'missing') return new Response('', { status: 404 });
  const bytes = readFileSync(join(folder, path));
  return new Response(path.endsWith('.part01') && broken === 'short' ? bytes.subarray(9) : bytes);
};

beforeAll(() => {
  const sha256 = 'a'.repeat(64);
  writeFileSync(join(folder, 'engine.wasm'), whole);
  writeFileSync(join(folder, 'small.json'), '{}');
  const files = [
    { path: 'engine.wasm', bytes: 250, sha256, source: 'kept' },
    { path: 'small.json', bytes: 2, sha256 }
  ];
  writeFileSync(join(folder, 'MANIFEST.json'), JSON.stringify({ revision: 'r', files }));
  splitLargeFiles(folder, 100);
  vi.stubGlobal('fetch', server);
  serveSplitFiles(
    listed().map((file) => filesBelow('models/', file)),
    ROOT
  );
});
afterAll(() => {
  vi.stubGlobal('fetch', realFetch);
  rmSync(folder, { recursive: true });
});

const listed = () =>
  parseManifestFiles(JSON.parse(readFileSync(join(folder, 'MANIFEST.json'), 'utf8')).files);

it('cuts up only large files and lists what is on the server', () => {
  const parts = ['engine.wasm.part00', 'engine.wasm.part01', 'engine.wasm.part02'];
  expect(readdirSync(folder).sort()).toEqual(['MANIFEST.json', ...parts, 'small.json']);
  expect(deliveredFiles(listed()).map(({ path, bytes }) => [path, bytes])).toEqual([
    [parts[0], 100],
    [parts[1], 100],
    [parts[2], 50],
    ['small.json', 2]
  ]);
});

it('gives the engines the whole file again, with its size and type', async () => {
  requested.length = 0;
  const response = await fetch(`${ROOT}models/engine.wasm`);
  expect(response.headers.get('content-length')).toBe('250');
  expect(response.headers.get('content-type')).toBe('application/wasm');
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(whole);
  expect(requested).toEqual(['engine.wasm.part00', 'engine.wasm.part01', 'engine.wasm.part02']);
  expect(await (await fetch(`${ROOT}models/small.json`)).text()).toBe('{}');
});

it('fails instead of returning a damaged file', async () => {
  broken = 'missing';
  await expect((await fetch(`${ROOT}models/engine.wasm`)).arrayBuffer()).rejects.toThrow('part01');
  broken = 'short';
  await expect((await fetch(`${ROOT}models/engine.wasm`)).arrayBuffer()).rejects.toThrow('part01');
  broken = null;
});

it('refuses a manifest whose parts do not add up', () => {
  const [file] = listed();
  expect(() => parseManifestFiles([{ ...file, parts: file.parts!.slice(1) }])).toThrow('add up');
});

/// <reference lib="webworker" />
/**
 * text.worker.ts (M02.5–M02.7)
 *
 * Owns the Pyodide interpreter. The UI never waits on this thread: all
 * parsing runs here and only JSON-compatible data crosses back.
 *
 * The interpreter runtime (public/runtime/) and the generated Python package
 * (public/python/) are staged static assets with SHA-256 manifests — no CDN
 * is ever contacted.
 */
import { parseManifestFiles } from '../lib/assets/manifest-files';
import { loadPyodide, type PyodideInterface } from 'pyodide';
import type {
  ExtractOptions,
  ExtractionResult,
  SegmentResult,
  TextWorkerRequest,
  TextWorkerResponse
} from '../lib/text/protocol';

const ctx = self as unknown as DedicatedWorkerGlobalScope;

const PKG_DIR = '/opt/pandrator';

function detectKind(fileName: string): 'epub' | 'pdf' | 'text' {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.epub')) return 'epub';
  if (lower.endsWith('.pdf')) return 'pdf';
  return 'text';
}

let pyodidePromise: Promise<PyodideInterface> | null = null;

function assetRoot(): string {
  // Production worker lives at <base>/assets/<name>.js, so '../' is the
  // deployment base even under a subdirectory (M09.9). Dev serves from '/'.
  return import.meta.env.PROD
    ? new URL('../', import.meta.url).href
    : new URL(import.meta.env.BASE_URL, `${self.location.origin}/`).href;
}

function post(message: TextWorkerResponse): void {
  ctx.postMessage(message);
}

async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

interface RuntimeManifest {
  coreVersion: string;
  files: { path: string; sha256: string }[];
}

async function fetchVerified(url: string, expectedSha256?: string): Promise<ArrayBuffer> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to fetch ${url}: ${response.status}`);
  }
  const buffer = await response.arrayBuffer();
  if (expectedSha256) {
    const actual = await sha256Hex(buffer);
    if (actual !== expectedSha256) {
      throw new Error(`Integrity check failed for ${url}`);
    }
  }
  return buffer;
}

async function bootPyodide(requestId: string): Promise<PyodideInterface> {
  const root = assetRoot();

  post({ type: 'boot-status', requestId, stage: 'package' });
  const manifestBuffer = await fetchVerified(`${root}python/MANIFEST.json`);
  const manifest = JSON.parse(new TextDecoder().decode(manifestBuffer)) as RuntimeManifest;
  const files = parseManifestFiles(manifest.files);
  if (files.length !== 1 || files[0].path !== 'pandrator-core.zip') {
    throw new Error('Unsupported Python package manifest');
  }

  const fileBuffers = await Promise.all(
    files.map(async (file) => ({
      file,
      buffer: await fetchVerified(`${root}python/${file.path}`, file.sha256)
    }))
  );

  post({ type: 'boot-status', requestId, stage: 'runtime', total: files.length, loaded: 0 });
  const pyodide = await loadPyodide({ indexURL: `${root}runtime/` });
  post({ type: 'boot-status', requestId, stage: 'interpreter' });

  pyodide.FS.mkdirTree(PKG_DIR);
  fileBuffers.forEach(({ buffer }, index) => {
    pyodide.unpackArchive(buffer, 'zip', { extractDir: PKG_DIR });
    post({
      type: 'boot-status',
      requestId,
      stage: 'package',
      loaded: index + 1,
      total: files.length
    });
  });

  pyodide.runPython(`
import json as _pjson
import sys as _psys
_psys.path.insert(0, ${JSON.stringify(PKG_DIR)})
from pandrator.browser_core import api as _papi

def _pandrator_extract(path, remove_footnotes, filter_citations):
    with open(path, "rb") as _pfh:
        _pdata = _pfh.read()
    return _pjson.dumps(_papi.extract_epub(
        _pdata,
        remove_footnotes=bool(remove_footnotes),
        filter_citations=bool(filter_citations),
    ), ensure_ascii=False)

def _pandrator_extract_text(path, file_name):
    with open(path, "rb") as _pfh:
        _pdata = _pfh.read()
    return _pjson.dumps(_papi.extract_text(_pdata, file_name=file_name), ensure_ascii=False)

def _pandrator_segment(text, language, max_sentence_length):
    return _pjson.dumps(_papi.segment_text(text, {
        "language": language,
        "maxSentenceLength": max_sentence_length,
    }), ensure_ascii=False)
`);
  return pyodide;
}

function getPyodide(requestId: string): Promise<PyodideInterface> {
  if (!pyodidePromise) {
    pyodidePromise = bootPyodide(requestId).catch((error: unknown) => {
      // Allow a retry after a transient fetch/decode failure.
      pyodidePromise = null;
      throw error;
    });
  }
  return pyodidePromise;
}

async function handleExtract(request: ExtractRequest): Promise<void> {
  const started = performance.now();
  let inputPath: string | null = null;
  let booted: PyodideInterface | null = null;
  try {
    booted = await getPyodide(request.requestId);
    const options: ExtractOptions = request.options;
    const kind = options.kind ?? detectKind(request.fileName);
    let bytes = new Uint8Array(request.buffer);
    let effectiveKind: 'epub' | 'text' = kind === 'epub' ? 'epub' : 'text';
    if (kind === 'pdf') {
      // Lazily pulled chunk: pdf.js is never part of the EPUB/TXT path (M11.1).
      const { extractPdfText } = await import('./pdf-extract');
      const extracted = await extractPdfText(request.buffer);
      bytes = new TextEncoder().encode(extracted.text);
      effectiveKind = 'text';
    }
    const extension = effectiveKind === 'epub' ? 'epub' : 'txt';
    inputPath = `/tmp/pandrator-import-${request.requestId}.${extension}`;
    booted.FS.writeFile(inputPath, bytes);
    const json =
      effectiveKind === 'epub'
        ? booted.runPython(
            `_pandrator_extract(${JSON.stringify(inputPath)}, ` +
              `${options.removeFootnotes ? 1 : 0}, ${options.filterCitations ? 1 : 0})`
          )
        : booted.runPython(
            `_pandrator_extract_text(${JSON.stringify(inputPath)}, ` +
              `${JSON.stringify(request.fileName)})`
          );
    if (typeof json !== 'string') {
      throw new Error('Extraction returned a non-string payload');
    }
    const result = JSON.parse(json) as ExtractionResult;
    post({
      type: 'extract-result',
      requestId: request.requestId,
      projectId: request.projectId,
      runToken: request.runToken,
      result,
      ms: Math.round(performance.now() - started)
    });
  } catch (error: unknown) {
    post({
      type: 'extract-error',
      requestId: request.requestId,
      projectId: request.projectId,
      runToken: request.runToken,
      errorType: error instanceof Error ? error.name : 'Error',
      error: error instanceof Error ? error.message : String(error)
    });
  } finally {
    if (inputPath !== null && booted !== null) {
      try {
        booted.FS.unlink(inputPath);
      } catch {
        // Temporary file cleanup is best effort.
      }
    }
  }
}

type ExtractRequest = Extract<TextWorkerRequest, { type: 'extract' }>;

async function handleSegment(request: SegmentRequest): Promise<void> {
  const started = performance.now();
  try {
    const booted = await getPyodide(request.requestId);
    const json = booted.runPython(
      `_pandrator_segment(${JSON.stringify(request.text)}, ` +
        `${JSON.stringify(request.options.language)}, ` +
        `${request.options.maxSentenceLength ?? 'None'})`
    );
    if (typeof json !== 'string') {
      throw new Error('Segmentation returned a non-string payload');
    }
    const result = JSON.parse(json) as SegmentResult;
    post({
      type: 'segment-result',
      requestId: request.requestId,
      projectId: request.projectId,
      runToken: request.runToken,
      result,
      ms: Math.round(performance.now() - started)
    });
  } catch (error: unknown) {
    post({
      type: 'segment-error',
      requestId: request.requestId,
      projectId: request.projectId,
      runToken: request.runToken,
      errorType: error instanceof Error ? error.name : 'Error',
      error: error instanceof Error ? error.message : String(error)
    });
  }
}

type SegmentRequest = Extract<TextWorkerRequest, { type: 'segment' }>;

globalThis.addEventListener('message', (event: Event): void => {
  const request = (event as MessageEvent<TextWorkerRequest>).data;
  if (request?.type === 'extract') {
    void handleExtract(request);
  } else if (request?.type === 'segment') {
    void handleSegment(request);
  }
});

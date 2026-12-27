#!/usr/bin/env node
/**
 * Development/verification static file server (M01.6).
 *
 * Serves exactly one built directory with correct MIME types and optional
 * response headers. It deliberately implements NO application API: any
 * /api/* request receives 404 so e2e tests can prove the static build never
 * needs a backend.
 *
 * Usage:
 *   node scripts/serve-static.mjs [dir] [--port 4173] [--host 127.0.0.1]
 *     [--header "Name=Value"]... [--cross-origin-isolated] [--no-spa]
 *     [--base /prefix/]
 *
 * `--base /prefix/` serves the whole build below a subpath (M09.9), the way
 * a static host would at e.g. https://user.github.io/repo/. Requests outside
 * the prefix hard-404 so an accidental absolute-path URL fails loudly in
 * tests instead of being papered over by a redirect.
 */
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import process from 'node:process';

const args = process.argv.slice(2);
const positional = [];
const headers = new Map();
let port = 4173;
let host = '127.0.0.1';
let crossOriginIsolated = false;
let spaFallback = true;
let basePrefix = '';

for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg === '--port') {
    port = Number(args[++i]);
  } else if (arg === '--host') {
    host = String(args[++i]);
  } else if (arg === '--base') {
    const value = String(args[++i] ?? '');
    if (!value.startsWith('/') || !value.endsWith('/')) {
      console.error(`--base must look like /prefix/, got: ${value}`);
      process.exit(2);
    }
    basePrefix = value;
  } else if (arg === '--header') {
    const value = String(args[++i]);
    const eq = value.indexOf('=');
    if (eq <= 0) {
      console.error(`--header expects Name=Value, got: ${value}`);
      process.exit(2);
    }
    headers.set(value.slice(0, eq).trim(), value.slice(eq + 1).trim());
  } else if (arg === '--cross-origin-isolated') {
    crossOriginIsolated = true;
  } else if (arg === '--no-spa') {
    spaFallback = false;
  } else if (arg === '--help' || arg === '-h') {
    console.log(
      'Usage: node scripts/serve-static.mjs [dir] [--port N] [--host H] [--header K=V]... [--cross-origin-isolated] [--no-spa] [--base /prefix/]'
    );
    process.exit(0);
  } else {
    positional.push(arg);
  }
}

const root = path.resolve(positional[0] ?? 'dist');
if (!existsSync(root) || !statSync(root).isDirectory()) {
  console.error(`Not a directory: ${root}`);
  process.exit(2);
}

const MIME = /** @type {Record<string, string>} */ ({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.flac': 'audio/flac',
  '.opus': 'audio/ogg',
  '.m4b': 'audio/mp4',
  '.zip': 'application/zip'
});

/**
 * @param {string} filePath
 * @returns {string}
 */
function contentType(filePath) {
  return MIME[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {string | Buffer} body
 * @param {string} [type]
 * @param {Record<string, string>} [extraHeaders]
 */
function send(res, status, body, type = 'text/plain; charset=utf-8', extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': type,
    'Content-Length': Buffer.byteLength(body),
    ...extraHeaders
  });
  res.end(body);
}

/**
 * @param {string} filePath
 * @returns {Record<string, string>}
 */
function commonHeaders(filePath) {
  const out = /** @type {Record<string, string>} */ ({});
  // Vite emits content-hashed files under /assets/; those are safe to cache
  // forever (M09.4). Everything else must revalidate so upgrades are versioned
  // (M09.7).
  const normalized = filePath.split(path.sep).join('/');
  if (normalized.includes('/assets/') || /\.[0-9a-f]{8,}\.[a-z0-9]+$/i.test(filePath)) {
    out['Cache-Control'] = 'public, max-age=31536000, immutable';
  } else {
    out['Cache-Control'] = 'no-cache';
  }
  return out;
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 */
const server = createServer((req, res) => {
  const requestUrl = new URL(req.url ?? '/', `http://${host}:${port}`);
  let pathname = decodeURIComponent(requestUrl.pathname);

  // Subpath hosting (M09.9): only the prefix is served; everything else 404s
  // so absolute-path regressions surface immediately.
  if (basePrefix !== '') {
    if (pathname === basePrefix.slice(0, -1)) {
      res.writeHead(301, { Location: basePrefix });
      res.end();
      return;
    }
    if (!pathname.startsWith(basePrefix)) {
      send(res, 404, `Not found (server mounted at ${basePrefix}): ${pathname}`);
      return;
    }
    pathname = `/${pathname.slice(basePrefix.length)}`;
  }

  // Hard 404 for backend routes: the static build must never call an API.
  if (pathname === '/api' || pathname.startsWith('/api/')) {
    send(res, 404, '{"error":"no API in static build"}', 'application/json');
    return;
  }

  if (pathname.endsWith('/')) {
    pathname += 'index.html';
  }

  let filePath = path.normalize(path.join(root, pathname));
  if (!filePath.startsWith(root)) {
    send(res, 403, 'Forbidden');
    return;
  }

  if (!existsSync(filePath) || !statSync(filePath).isFile()) {
    const hasExtension = path.extname(pathname) !== '';
    if (spaFallback && !hasExtension && existsSync(path.join(root, 'index.html'))) {
      filePath = path.join(root, 'index.html');
    } else {
      send(res, 404, `Not found: ${pathname}`);
      return;
    }
  }

  const base = {
    'Content-Type': contentType(filePath),
    ...commonHeaders(filePath),
    ...Object.fromEntries(headers)
  };
  if (crossOriginIsolated) {
    base['Cross-Origin-Opener-Policy'] = 'same-origin';
    base['Cross-Origin-Embedder-Policy'] = 'require-corp';
    base['Cross-Origin-Resource-Policy'] = 'same-origin';
  }

  const stat = statSync(filePath);
  // Weak validator from size+mtime: lets the browser revalidate the large
  // staged model files with 304s instead of re-downloading them (M09.4,
  // M09.7), the way a production static host would.
  const etag = `W/"${stat.size}-${Math.floor(stat.mtimeMs)}"`;
  const ifNoneMatch = req.headers['if-none-match'];
  if (ifNoneMatch && ifNoneMatch.split(',').some((tag) => tag.trim() === etag)) {
    res.writeHead(304, { ...base, ETag: etag });
    res.end();
    return;
  }
  const headersWithEtag = { ...base, ETag: etag };

  // HEAD responses must carry the same headers without a body so runtime
  // asset-length verification can run cheaply (M09.4).
  if (req.method === 'HEAD') {
    res.writeHead(200, {
      ...headersWithEtag,
      'Content-Length': stat.size,
      'Accept-Ranges': 'bytes'
    });
    res.end();
    return;
  }

  const range = req.headers['range'];
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (match) {
      const start = match[1] ? Number(match[1]) : 0;
      const end = match[2] ? Number(match[2]) : stat.size - 1;
      if (start <= end && start < stat.size) {
        res.writeHead(206, {
          ...base,
          'Content-Range': `bytes ${start}-${end}/${stat.size}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': end - start + 1
        });
        createReadStream(filePath, { start, end }).pipe(res);
        return;
      }
    }
  }

  res.writeHead(200, { ...headersWithEtag, 'Content-Length': stat.size, 'Accept-Ranges': 'bytes' });
  createReadStream(filePath).pipe(res);
});

server.listen(port, host, () => {
  console.log(
    `Static server: http://${host}:${port}${basePrefix || '/'} -> ${root}${
      basePrefix !== '' ? ` (mounted below ${basePrefix})` : ''
    }`
  );
  console.log('No application API is served. /api/* returns 404 by design.');
});

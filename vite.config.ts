import { svelte } from '@sveltejs/vite-plugin-svelte';
import { stampCacheVersions } from './scripts/cache-versions.mjs';
import { splitLargeFiles } from './scripts/split-large-files.mjs';
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultClientConditions, defineConfig, type Plugin } from 'vite';

// Relative default so the build works below any static subdirectory (M01.3,
// M09.9). Override with VITE_BASE_PATH=/some/path/ when hosting at a root
// path that requires an absolute base.
const base = process.env['VITE_BASE_PATH'] ?? './';

/**
 * Stamp dist/sw.js with a content hash of the shell (index.html + hashed
 * bundle names), plus independent manifest hashes for model/Python/runtime
 * caches. Updates invalidate exactly the changed asset groups (M09.2/M09.7).
 */
function stampServiceWorker(): Plugin {
  const distDir = fileURLToPath(new URL('./dist', import.meta.url));
  return {
    name: 'pandrator:stamp-service-worker',
    apply: 'build',
    closeBundle() {
      const swPath = join(distDir, 'sw.js');
      if (!existsSync(swPath)) {
        return;
      }
      const html = readFileSync(join(distDir, 'index.html'), 'utf8');
      const assetsDir = join(distDir, 'assets');
      const assets = existsSync(assetsDir) ? readdirSync(assetsDir).sort().join(',') : '';
      const source = readFileSync(swPath, 'utf8');
      const optional = (engine: string): string => {
        const path = join(distDir, 'models', engine, 'MANIFEST.json');
        return existsSync(path) ? readFileSync(path, 'utf8') : 'not shipped';
      };
      const stamped = stampCacheVersions(source, {
        shell: `${html}\n${assets}`,
        model: readFileSync(join(distDir, 'models/kokoro/MANIFEST.json'), 'utf8'),
        supertonic: optional('supertonic'),
        phonon: optional('phonon'),
        python: readFileSync(join(distDir, 'python/MANIFEST.json'), 'utf8'),
        runtime: readFileSync(join(distDir, 'runtime/MANIFEST.json'), 'utf8')
      });
      if (stamped !== source) {
        writeFileSync(swPath, stamped);
      }
    }
  };
}

/**
 * Vite copies all of public/. Ship only model files a manifest lists, so
 * leftovers from earlier staging never reach a deployment, and cut the large
 * ones into parts that every host accepts.
 */
function packModelFiles(engine: 'kokoro' | 'supertonic' | 'phonon'): Plugin {
  const modelDir = fileURLToPath(new URL(`./dist/models/${engine}`, import.meta.url));
  return {
    name: `pandrator:pack-${engine}-files`,
    apply: 'build',
    closeBundle() {
      const manifestPath = join(modelDir, 'MANIFEST.json');
      if (!existsSync(manifestPath)) return;
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
        files: { path: string }[];
      };
      const listed = new Set(['MANIFEST.json', ...manifest.files.map((file) => file.path)]);
      for (const entry of readdirSync(modelDir, { recursive: true, withFileTypes: true })) {
        const path = join(entry.parentPath, entry.name);
        const name = path.slice(modelDir.length + 1).replaceAll('\\', '/');
        if (entry.isFile() && !listed.has(name)) rmSync(path);
      }
      splitLargeFiles(modelDir);
    }
  };
}

/**
 * Emit dist/precache-manifest.json: every hashed shell asset (entry bundle,
 * CSS, workers, lazily imported chunks such as the MP3 encoder). The service
 * worker installs them alongside index.html so any code path — including
 * dynamic imports and `new Worker(...)` script fetches — resolves offline
 * (M09.6). The staged model/runtime trees are listed separately by their own
 * manifests and never appear here (M09.6).
 */
function precacheManifest(): Plugin {
  const distDir = fileURLToPath(new URL('./dist', import.meta.url));
  return {
    name: 'pandrator:precache-manifest',
    apply: 'build',
    closeBundle() {
      const assetsDir = join(distDir, 'assets');
      if (!existsSync(assetsDir)) {
        return;
      }
      const urls = readdirSync(assetsDir)
        .sort()
        .map((file) => `./assets/${file}`);
      writeFileSync(join(distDir, 'precache-manifest.json'), `${JSON.stringify(urls, null, 2)}\n`);
    }
  };
}

export default defineConfig({
  base,
  plugins: [
    svelte(),
    packModelFiles('kokoro'),
    packModelFiles('supertonic'),
    packModelFiles('phonon'),
    precacheManifest(),
    stampServiceWorker()
  ],
  server: {
    watch: { ignored: ['**/native-pandrator/**'] },
    // Cross-origin isolation gives SharedArrayBuffer to the dev page so
    // ONNX Runtime's threaded WASM path matches production.
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Cross-Origin-Resource-Policy': 'same-origin'
    }
  },
  resolve: {
    // ORT's native WebGPU provider fixes Firefox numerical corruption in JSEP.
    alias: [{ find: /^onnxruntime-web$/, replacement: 'onnxruntime-web/webgpu' }],
    // ONNX Runtime exposes an external-WASM export specifically for bundlers.
    // Use staged, version-matched binaries instead of emitting a second copy
    // into the shell's assets/precache set.
    conditions: [...defaultClientConditions, 'onnxruntime-web-use-extern-wasm']
  },
  build: {
    outDir: 'dist',
    target: 'es2022',
    // Model/runtime assets are staged separately and must keep stable names
    // for immutable caching (M09.4).
    assetsDir: 'assets'
  },
  worker: { format: 'es' }
});

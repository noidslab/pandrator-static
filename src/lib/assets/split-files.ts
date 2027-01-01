/**
 * Joins files that the build cut into parts for hosts with a size limit
 * (scripts/split-large-files.mjs). The speech engines download their own files
 * and know nothing of parts, so this answers their `fetch` for the whole file.
 * Every part is an ordinary download of its own, which the service worker saves.
 */
import type { ManifestFile } from './manifest-files';

const splitFiles = new Map<string, { file: ManifestFile; urls: string[] }>();
let download: typeof fetch | null = null;

/** From now on `fetch` in this worker finds these files, whose paths start at `root`. */
export function serveSplitFiles(files: ManifestFile[], root: string): void {
  for (const file of files) {
    if (!file.parts) continue;
    const urls = file.parts.map((part) => new URL(part.path, root).href);
    splitFiles.set(new URL(file.path, root).href, { file, urls });
  }
  if (download || splitFiles.size === 0) return;
  const original = globalThis.fetch.bind(globalThis);
  download = original;
  globalThis.fetch = (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const split = splitFiles.get(url);
    return split ? fetchJoined(original, split.file, split.urls) : original(input, init);
  };
}

async function fetchJoined(
  original: typeof fetch,
  { path, bytes, parts = [] }: ManifestFile,
  urls: string[]
): Promise<Response> {
  const first = await original(urls[0]);
  if (!first.ok || !first.body) return first;
  let reader = first.body.getReader();
  let index = 0;
  let received = 0;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      for (;;) {
        const { done, value } = await reader.read();
        if (!done) {
          received += value.length;
          controller.enqueue(value);
          return;
        }
        if (received !== parts[index].bytes)
          throw new Error(`Incomplete download: ${parts[index].path}`);
        index += 1;
        received = 0;
        if (index === urls.length) {
          controller.close();
          return;
        }
        const next = await original(urls[index]);
        if (!next.ok || !next.body)
          throw new Error(`Download failed: ${parts[index].path} (${next.status})`);
        reader = next.body.getReader();
      }
    },
    cancel: (reason) => reader.cancel(reason)
  });
  return new Response(body, {
    headers: {
      'Content-Length': String(bytes),
      // Browsers compile WebAssembly while it downloads only with its own type.
      'Content-Type': path.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream'
    }
  });
}

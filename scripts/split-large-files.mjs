import { createHash } from 'node:crypto';
import { closeSync, openSync, readFileSync, readSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Some static hosts, Cloudflare among them, take no file above 25 MiB. */
export const LARGEST_FILE = 24 * 1024 * 1024;

/**
 * Cut every large file that a manifest lists into parts, and list those with it.
 * The app joins them again while it downloads (src/lib/assets/split-files.ts).
 * @param {string} folder the folder with MANIFEST.json, which is changed in place
 * @param {number} [largest]
 */
export function splitLargeFiles(folder, largest = LARGEST_FILE) {
  const manifestPath = join(folder, 'MANIFEST.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  for (const file of manifest.files) {
    if (file.bytes <= largest) continue;
    const whole = openSync(join(folder, file.path), 'r');
    file.parts = [];
    for (let start = 0; start < file.bytes; start += largest) {
      const part = Buffer.alloc(Math.min(largest, file.bytes - start));
      if (readSync(whole, part, 0, part.length, start) !== part.length)
        throw new Error(`${file.path} is shorter than its manifest says`);
      const path = `${file.path}.part${String(file.parts.length).padStart(2, '0')}`;
      writeFileSync(join(folder, path), part);
      const sha256 = createHash('sha256').update(part).digest('hex');
      file.parts.push({ path, bytes: part.length, sha256 });
    }
    closeSync(whole);
    rmSync(join(folder, file.path));
  }
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
}

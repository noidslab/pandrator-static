/** Shared validation for build-owned, same-origin asset inventories. */
export interface ManifestFile {
  path: string;
  bytes: number;
  sha256: string;
}

export function parseManifestFiles(raw: unknown): ManifestFile[] {
  if (!Array.isArray(raw) || raw.length === 0)
    throw new Error('Asset manifest files are malformed');
  const seen = new Set<string>();
  return raw.map((value: unknown) => {
    const file = value as Partial<ManifestFile> | null;
    if (
      !file ||
      typeof file.path !== 'string' ||
      !/^[A-Za-z0-9_-]+(?:[./-][A-Za-z0-9_-]+)*$/.test(file.path) ||
      seen.has(file.path) ||
      !Number.isSafeInteger(file.bytes) ||
      file.bytes! <= 0 ||
      typeof file.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(file.sha256)
    ) {
      throw new Error('Asset manifest file is malformed or duplicated');
    }
    seen.add(file.path);
    return { path: file.path, bytes: file.bytes!, sha256: file.sha256 };
  });
}

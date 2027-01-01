/** Shared validation for build-owned, same-origin asset inventories. */
export interface ManifestFile {
  path: string;
  bytes: number;
  sha256: string;
  /** The files to download instead, in order, where the build cut a large one up. */
  parts?: ManifestFile[];
}

/** What is really on the server: the parts of a file that was cut up, or else the file. */
export function deliveredFiles(files: ManifestFile[]): ManifestFile[] {
  return files.flatMap((file) => file.parts ?? [file]);
}

/** The same file with its paths starting at another folder. */
export function filesBelow(root: string, file: ManifestFile): ManifestFile {
  return {
    ...file,
    path: `${root}${file.path}`,
    ...(file.parts ? { parts: file.parts.map((part) => filesBelow(root, part)) } : {})
  };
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
    const whole = { path: file.path, bytes: file.bytes!, sha256: file.sha256 };
    if (file.parts === undefined) return whole;
    const parts = parseManifestFiles(file.parts);
    if (parts.reduce((sum, part) => sum + part.bytes, 0) !== whole.bytes)
      throw new Error(`Parts of ${whole.path} do not add up`);
    return { ...whole, parts };
  });
}

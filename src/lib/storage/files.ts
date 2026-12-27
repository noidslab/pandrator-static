/**
 * OPFS-backed file store (M04.2, M04.3).
 *
 * A small interface so the commit/recovery logic can be exercised in node
 * integration tests with `MemoryFileStore` while production uses real OPFS.
 * Writes are full-file create+close; no rename-based commit is relied on for
 * correctness (section 5) — the IndexedDB publish step is what makes a take
 * valid.
 */

export interface FileStat {
  size: number;
}

/**
 * Random-access append/patch writer for streaming exports (M08.7).
 * Data becomes visible only after `close()`; `abort()` discards it (M08.12).
 */
export interface ByteWriter {
  write(position: number, data: Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
}

export interface FileStore {
  write(path: string, data: Uint8Array | Blob): Promise<FileStat>;
  read(path: string): Promise<Uint8Array>;
  readBlob(path: string): Promise<Blob>;
  /** Bounded read — never requires the whole file in memory. */
  readSlice(path: string, offset: number, length: number): Promise<Uint8Array>;
  stat(path: string): Promise<FileStat | null>;
  remove(path: string): Promise<void>;
  listFiles(dirPath: string): Promise<string[]>;
  listDirs(dirPath: string): Promise<string[]>;
  removeDir(dirPath: string): Promise<void>;
  openWriter(path: string): Promise<ByteWriter>;
}

function splitPath(path: string): string[] {
  const parts = path.split('/').filter((part) => part.length > 0);
  if (parts.some((part) => part === '.' || part === '..')) {
    throw new Error(`Unsafe file path: ${path}`);
  }
  return parts;
}

type DirHandle = FileSystemDirectoryHandle;

/**
 * TS's lib.dom predates the async iterator helpers on directory handles and
 * types BufferSource as non-shared ArrayBuffer; these casts describe the
 * runtime reality (never SharedArrayBuffer here).
 */
type IteratableDirHandle = DirHandle & {
  entries(): AsyncIterableIterator<[string, FileSystemHandle]>;
};

/** Production store on the origin-private file system. */
export class OpfsFileStore implements FileStore {
  private rootPromise: Promise<DirHandle> | null = null;

  private root(): Promise<DirHandle> {
    this.rootPromise ??= navigator.storage.getDirectory();
    return this.rootPromise;
  }

  private async dirFor(path: string, create: boolean): Promise<{ dir: DirHandle; name: string }> {
    const parts = splitPath(path);
    const name = parts.pop();
    if (name === undefined) {
      throw new Error(`Path has no file name: ${path}`);
    }
    let dir = await this.root();
    for (const part of parts) {
      dir = await dir.getDirectoryHandle(part, { create });
    }
    return { dir, name };
  }

  async write(path: string, data: Uint8Array | Blob): Promise<FileStat> {
    const { dir, name } = await this.dirFor(path, true);
    const handle = await dir.getFileHandle(name, { create: true });
    const writable = await handle.createWritable();
    try {
      await writable.write(data as BlobPart);
    } catch (error) {
      // Release the file so recovery can sweep it later, and report why the
      // write failed rather than that a failed stream cannot be closed.
      await writable.close().catch(() => {});
      throw error;
    }
    await writable.close(); // Flushes and releases the file.
    const file = await handle.getFile();
    return { size: file.size };
  }

  async read(path: string): Promise<Uint8Array> {
    const { dir, name } = await this.dirFor(path, false);
    const handle = await dir.getFileHandle(name);
    return new Uint8Array(await (await handle.getFile()).arrayBuffer());
  }

  async readBlob(path: string): Promise<Blob> {
    const { dir, name } = await this.dirFor(path, false);
    const handle = await dir.getFileHandle(name);
    return handle.getFile();
  }

  async readSlice(path: string, offset: number, length: number): Promise<Uint8Array> {
    const blob = await this.readBlob(path);
    return new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer());
  }

  async stat(path: string): Promise<FileStat | null> {
    try {
      const { dir, name } = await this.dirFor(path, false);
      const handle = await dir.getFileHandle(name);
      const file = await handle.getFile();
      return { size: file.size };
    } catch {
      return null;
    }
  }

  async remove(path: string): Promise<void> {
    try {
      const { dir, name } = await this.dirFor(path, false);
      await dir.removeEntry(name);
    } catch {
      // Already gone — removal is idempotent for reconciliation.
    }
  }

  async openWriter(path: string): Promise<ByteWriter> {
    const { dir, name } = await this.dirFor(path, true);
    const handle = await dir.getFileHandle(name, { create: true });
    const writable = await handle.createWritable({ keepExistingData: false });
    let closed = false;
    const guard = (): void => {
      if (closed) throw new Error('Writer is closed');
    };
    return {
      write: async (position, data) => {
        guard();
        if (!Number.isSafeInteger(position) || position < 0) {
          throw new RangeError(`Invalid write position: ${position}`);
        }
        // Explicit position per chunk: a muxer may seek back (M08.7).
        await writable.write({ type: 'write', position, data: data as unknown as BufferSource });
      },
      close: async () => {
        if (closed) return;
        closed = true;
        await writable.close();
      },
      abort: async () => {
        if (closed) return;
        closed = true;
        await writable.abort();
      }
    };
  }

  async listFiles(dirPath: string): Promise<string[]> {
    const dir = await this.handleFor(dirPath, false);
    if (!dir) return [];
    const names: string[] = [];
    for await (const [name, handle] of (dir as IteratableDirHandle).entries()) {
      if (handle.kind === 'file') names.push(name);
    }
    return names.sort();
  }

  async listDirs(dirPath: string): Promise<string[]> {
    const dir = await this.handleFor(dirPath, false);
    if (!dir) return [];
    const names: string[] = [];
    for await (const [name, handle] of (dir as IteratableDirHandle).entries()) {
      if (handle.kind === 'directory') names.push(name);
    }
    return names.sort();
  }

  async removeDir(dirPath: string): Promise<void> {
    const parts = splitPath(dirPath);
    if (parts.length === 0) {
      // Never recursively clear the OPFS root.
      return;
    }
    let dir = await this.root();
    for (const part of parts) {
      try {
        dir = await dir.getDirectoryHandle(part);
      } catch {
        return; // Nothing to remove.
      }
    }
    const parent = await this.handleFor(parts.slice(0, -1).join('/'), false);
    if (parent) {
      await parent.removeEntry(parts[parts.length - 1], { recursive: true });
    }
  }

  private async handleFor(dirPath: string, create: boolean): Promise<DirHandle | null> {
    const parts = splitPath(dirPath);
    if (parts.length === 0) {
      return this.root();
    }
    let dir = await this.root();
    for (const part of parts) {
      try {
        dir = await dir.getDirectoryHandle(part, { create });
      } catch {
        return null;
      }
    }
    return dir;
  }
}

interface MemoryEntry {
  data: Uint8Array;
}

/** In-memory store for integration tests (node) — same observable semantics. */
export class MemoryFileStore implements FileStore {
  private readonly files = new Map<string, MemoryEntry>();
  private readonly dirs = new Set<string>();

  async write(path: string, data: Uint8Array | Blob): Promise<FileStat> {
    const bytes =
      data instanceof Uint8Array ? data.slice() : new Uint8Array(await data.arrayBuffer());
    this.files.set(splitPath(path).join('/'), { data: bytes });
    this.markDirs(path);
    return { size: bytes.byteLength };
  }

  private markDirs(path: string): void {
    const parts = splitPath(path);
    for (let i = 0; i < parts.length - 1; i += 1) {
      this.dirs.add(parts.slice(0, i + 1).join('/'));
    }
  }

  async read(path: string): Promise<Uint8Array> {
    const entry = this.files.get(splitPath(path).join('/'));
    if (!entry) throw new Error(`File not found: ${path}`);
    return entry.data.slice();
  }

  async readBlob(path: string): Promise<Blob> {
    const bytes = await this.read(path);
    return new Blob([bytes as unknown as BlobPart]);
  }

  async readSlice(path: string, offset: number, length: number): Promise<Uint8Array> {
    const bytes = await this.read(path);
    return bytes.slice(offset, offset + length);
  }

  async stat(path: string): Promise<FileStat | null> {
    const entry = this.files.get(splitPath(path).join('/'));
    return entry ? { size: entry.data.byteLength } : null;
  }

  async remove(path: string): Promise<void> {
    this.files.delete(splitPath(path).join('/'));
  }

  async listFiles(dirPath: string): Promise<string[]> {
    const prefix = splitPath(dirPath).join('/');
    const out: string[] = [];
    for (const key of this.files.keys()) {
      if (prefix === '') {
        if (!key.includes('/')) out.push(key);
      } else if (key.startsWith(`${prefix}/`) && !key.slice(prefix.length + 1).includes('/')) {
        out.push(key.slice(prefix.length + 1));
      }
    }
    return out.sort();
  }

  async listDirs(dirPath: string): Promise<string[]> {
    const prefix = splitPath(dirPath).join('/');
    const out = new Set<string>();
    for (const key of this.dirs) {
      if (prefix === '') {
        out.add(key.split('/')[0]);
      } else if (key.startsWith(`${prefix}/`)) {
        out.add(key.slice(prefix.length + 1).split('/')[0]);
      }
    }
    return [...out].sort();
  }

  async removeDir(dirPath: string): Promise<void> {
    const prefix = splitPath(dirPath).join('/');
    if (prefix === '') {
      this.files.clear();
      this.dirs.clear();
      return;
    }
    for (const key of [...this.files.keys()]) {
      if (key.startsWith(`${prefix}/`)) this.files.delete(key);
    }
    for (const key of [...this.dirs]) {
      if (key === prefix || key.startsWith(`${prefix}/`)) this.dirs.delete(key);
    }
  }

  async openWriter(path: string): Promise<ByteWriter> {
    const key = splitPath(path).join('/');
    this.markDirs(path);
    const chunks = new Map<number, Uint8Array>();
    let closed = false;
    const guard = (): void => {
      if (closed) throw new Error('Writer is closed');
    };
    return {
      write: async (position, data) => {
        guard();
        if (!Number.isSafeInteger(position) || position < 0) {
          throw new RangeError(`Invalid write position: ${position}`);
        }
        chunks.set(position, data.slice());
      },
      close: async () => {
        if (closed) return;
        closed = true;
        let end = 0;
        for (const [position, data] of chunks) end = Math.max(end, position + data.byteLength);
        const out = new Uint8Array(end);
        for (const [position, data] of [...chunks.entries()].sort((a, b) => a[0] - b[0])) {
          out.set(data, position);
        }
        this.files.set(key, { data: out });
      },
      abort: async () => {
        closed = true;
        chunks.clear();
      }
    };
  }

  /** Test helper: expose raw file count for orphan assertions. */
  get size(): number {
    return this.files.size;
  }
}

let activeStore: FileStore | null = null;

export function getFileStore(): FileStore {
  activeStore ??= new OpfsFileStore();
  return activeStore;
}

/** Test seam — pass explicit stores instead in production code paths. */
export function setFileStore(store: FileStore | null): void {
  activeStore = store;
}

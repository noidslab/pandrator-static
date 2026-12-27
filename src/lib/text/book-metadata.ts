import { blobSource, readCentralDirectory, readZipEntry } from '../storage/zip';

export interface BookMetadata {
  title?: string;
  author?: string;
  coverDataUrl?: string;
}
export const MAX_COVER_BYTES = 2 * 1024 * 1024;
const clean = (value: string | null | undefined) =>
  value?.replace(/\s+/g, ' ').trim().slice(0, 500) || undefined;

export function coverDataUrl(bytes: Uint8Array): string {
  if (bytes.length > MAX_COVER_BYTES) throw new Error('Choose a cover smaller than 2 MB.');
  const png = [137, 80, 78, 71, 13, 10, 26, 10].every((n, i) => bytes[i] === n);
  const jpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (!png && !jpeg) throw new Error('Choose a PNG or JPEG cover.');
  let binary = '';
  for (let at = 0; at < bytes.length; at += 8192)
    binary += String.fromCharCode(...bytes.subarray(at, at + 8192));
  return `data:image/${png ? 'png' : 'jpeg'};base64,${btoa(binary)}`;
}

export function decodeCover(url?: string): { data: Uint8Array; mimeType: string } | undefined {
  if (!url) return;
  const match = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=]+)$/.exec(url);
  if (!match || match[2].length > Math.ceil(MAX_COVER_BYTES / 3) * 4)
    throw new Error('Invalid saved cover');
  const data = Uint8Array.from(atob(match[2]), (c) => c.charCodeAt(0));
  coverDataUrl(data); // Validate signature and size, including restored backups.
  return { data, mimeType: match[1] };
}

function xml(text: string): Document {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('Invalid metadata XML');
  return doc;
}
function elements(doc: Document, name: string): Element[] {
  return Array.from(doc.getElementsByTagNameNS('*', name));
}
function field(doc: Document, name: string) {
  return clean(elements(doc, name)[0]?.textContent);
}

/** Best effort and local only. Metadata failure never rejects a readable book. */
export async function extractBookMetadata(
  bytes: Uint8Array,
  fileName: string
): Promise<BookMetadata> {
  const result: BookMetadata = {};
  const extension = fileName.split('.').pop()?.toLowerCase();
  try {
    if (['epub', 'docx', 'odt'].includes(extension ?? '')) {
      const blob = new Blob([bytes as BlobPart]);
      const source = blobSource(blob);
      const entries = await readCentralDirectory(source, blob.size, {
        maxEntries: 20000,
        maxEntryBytes: 128 * 1024 * 1024,
        maxTotalBytes: 512 * 1024 * 1024
      });
      const read = async (name: string, max = 1024 * 1024) => {
        const entry = entries.find((e) => e.name === name);
        if (!entry || entry.uncompressedSize > max)
          throw new Error('Metadata entry missing or too large');
        return readZipEntry(source, entry);
      };
      const readXml = async (name: string) => xml(new TextDecoder().decode(await read(name)));
      if (extension === 'epub') {
        const container = await readXml('META-INF/container.xml');
        const opfPath = elements(container, 'rootfile')[0]?.getAttribute('full-path');
        if (!opfPath) return result;
        const opf = await readXml(opfPath);
        result.title = field(opf, 'title');
        result.author = clean(
          elements(opf, 'creator')
            .map((e) => e.textContent)
            .join(', ')
        );
        const items = elements(opf, 'item');
        const coverId = elements(opf, 'meta')
          .find((e) => e.getAttribute('name') === 'cover')
          ?.getAttribute('content');
        const cover =
          items.find((e) => e.getAttribute('properties')?.split(/\s+/).includes('cover-image')) ??
          items.find((e) => coverId && e.getAttribute('id') === coverId);
        const href = cover?.getAttribute('href');
        if (href) {
          const base = new URL(opfPath, 'https://epub.invalid/');
          const url = new URL(href, base);
          if (url.origin === base.origin)
            result.coverDataUrl = coverDataUrl(
              await read(decodeURIComponent(url.pathname.slice(1)), MAX_COVER_BYTES)
            );
        }
      } else {
        const doc = await readXml(extension === 'docx' ? 'docProps/core.xml' : 'meta.xml');
        result.title = field(doc, 'title');
        result.author = field(doc, 'creator') ?? field(doc, 'initial-creator');
      }
    } else if (extension === 'html' || extension === 'htm') {
      const doc = new DOMParser().parseFromString(
        new TextDecoder().decode(bytes.subarray(0, 256 * 1024)),
        'text/html'
      );
      result.title = clean(doc.querySelector('title')?.textContent);
      result.author = clean(doc.querySelector('meta[name="author" i]')?.getAttribute('content'));
    } else if (['txt', 'md', 'markdown'].includes(extension ?? '')) {
      const text = new TextDecoder().decode(bytes.subarray(0, 8192));
      // Explicit labels only: avoid guessing a prose sentence is the book's title.
      result.title =
        clean(/^Title:\s*(.+)$/im.exec(text)?.[1]) ??
        (extension !== 'txt' ? clean(/^#\s+(.+)$/m.exec(text)?.[1]) : undefined);
      result.author = clean(/^Author:\s*(.+)$/im.exec(text)?.[1]);
    }
  } catch {
    /* Optional metadata; retain fields already extracted, including title if cover fails. */
  }
  return result;
}

import { getDb } from './db';
import { decodeCover, type BookMetadata } from '../text/book-metadata';

/** Merge only metadata into the latest record; do not overwrite a concurrent text revision. */
export async function saveBookMetadata(projectId: string, metadata: BookMetadata) {
  if (!metadata.title?.trim()) throw new Error('Please give the book a title.');
  decodeCover(metadata.coverDataUrl);
  const db = await getDb();
  const tx = db.transaction('projects', 'readwrite');
  const project = await tx.store.get(projectId);
  if (!project) {
    await tx.done;
    throw new Error('Book no longer exists.');
  }
  const updated = {
    ...project,
    title: metadata.title.trim().slice(0, 500),
    author: metadata.author?.trim().slice(0, 500) || '',
    coverDataUrl: metadata.coverDataUrl || '',
    updatedAt: Date.now()
  };
  await tx.store.put(updated);
  await tx.done;
  return updated;
}

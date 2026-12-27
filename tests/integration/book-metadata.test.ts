import { beforeEach, expect, it } from 'vitest';
import { freshState, makeProject } from './helpers';
import { clearAll, getRecord, putRecord } from '../../src/lib/storage/db';
import { saveBookMetadata } from '../../src/lib/storage/book-metadata';
import { coverDataUrl, decodeCover, extractBookMetadata } from '../../src/lib/text/book-metadata';
import { createBackupBlob, importBackup } from '../../src/lib/storage/project-backup';
const png = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1ioAAAAASUVORK5CYII=',
    'base64'
  )
);
beforeEach(async () => {
  await freshState();
  await putRecord('projects', makeProject());
});
it('persists editable book details across backup/restore without changing revision', async () => {
  const original = (await getRecord('projects', 'p1'))!;
  await saveBookMetadata('p1', {
    title: 'New title',
    author: 'An Author',
    coverDataUrl: coverDataUrl(png)
  });
  expect((await getRecord('projects', 'p1'))?.activeRevisionId).toBe(original.activeRevisionId);
  const backup = await createBackupBlob('p1');
  await clearAll();
  await importBackup(backup);
  const restored = (await getRecord('projects', 'p1'))!;
  expect(restored).toMatchObject({ title: 'New title', author: 'An Author' });
  expect(decodeCover(restored.coverDataUrl)?.data).toEqual(png);
  await saveBookMetadata('p1', { title: 'New title', author: '', coverDataUrl: '' });
  expect((await getRecord('projects', 'p1'))?.coverDataUrl).toBe('');
});
it('rejects unsupported cover data and preserves the previous details', async () => {
  await expect(
    saveBookMetadata('p1', { title: 'Bad', coverDataUrl: 'data:image/svg+xml,<svg/>' })
  ).rejects.toThrow();
  expect((await getRecord('projects', 'p1'))?.title).toBe('Project p1');
  await expect(saveBookMetadata('p1', { title: '  ' })).rejects.toThrow();
});
it('extracts explicit text and markdown details without guessing prose or failing import', async () => {
  const bytes = (text: string) => new TextEncoder().encode(text);
  expect(
    await extractBookMetadata(bytes('Title: A Book\nAuthor: Ada\n\nOnce upon a time.'), 'book.txt')
  ).toMatchObject({ title: 'A Book', author: 'Ada' });
  expect(await extractBookMetadata(bytes('# A Book\n\nSome prose'), 'book.md')).toMatchObject({
    title: 'A Book'
  });
  expect(await extractBookMetadata(bytes('Once upon a time'), 'book.txt')).toMatchObject({
    title: undefined,
    author: undefined
  });
  expect(await extractBookMetadata(bytes('broken zip'), 'book.epub')).toEqual({});
});

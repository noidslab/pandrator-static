import { expect, test } from '@playwright/test';
import { pasteBook } from './screens';

test('the chapter list mounts only expanded pages and remembers narration overrides', async ({
  page
}) => {
  await page.goto('/');
  await pasteBook(page, 'A short seed for a review fixture.');
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('pandrator');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const project = await new Promise<{ id: string; activeRevisionId: string }>((resolve) => {
      const request = db.transaction('projects').objectStore('projects').getAll();
      request.onsuccess = () => resolve(request.result[0]);
    });
    const tx = db.transaction(['chapters', 'segments'], 'readwrite');
    tx.objectStore('chapters').clear();
    tx.objectStore('segments').clear();
    for (let chapter = 0; chapter < 2; chapter++) {
      tx.objectStore('chapters').put({
        id: `chapter-${chapter}`,
        projectId: project.id,
        revisionId: project.activeRevisionId,
        ordinal: chapter,
        title: chapter === 0 ? 'Copyright' : 'The story'
      });
      for (let row = 0; row < 60; row++) {
        tx.objectStore('segments').put({
          id: `segment-${chapter}-${row}`,
          projectId: project.id,
          revisionId: project.activeRevisionId,
          chapterId: `chapter-${chapter}`,
          ordinal: chapter * 60 + row,
          sourceText: `Paragraph ${row}.`,
          speechText: `Paragraph ${row}.`,
          textRevision: 1,
          pronunciationRevision: 0,
          boundaryAfter: 'paragraph'
        });
      }
    }
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  });
  await page.reload();
  await expect(page.getByTestId('passage')).toHaveCount(0);
  const chapters = page.getByTestId('chapter');
  await expect(chapters.first().getByRole('checkbox', { name: 'Narrate' })).not.toBeChecked();
  await chapters.first().getByRole('checkbox', { name: 'Narrate' }).check();
  await expect(page.getByTestId('chapters-meta')).toContainText('Untick a chapter');
  await chapters.first().getByTestId('chapter-toggle').click();
  await expect(page.getByTestId('passage')).toHaveCount(6);
  await chapters.nth(1).getByTestId('chapter-toggle').click();
  await expect(page.getByTestId('passage')).toHaveCount(6);
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(page.getByTestId('passage')).toHaveCount(6);
  await page.reload();
  await expect(chapters.first().getByRole('checkbox', { name: 'Narrate' })).toBeChecked();
  await expect(page.getByTestId('passage')).toHaveCount(0);
});

test('there is one preview, and it defaults publishing and index chapters to skipped', async ({
  page
}) => {
  await page.goto('/');
  await pasteBook(
    page,
    [
      '[[Chapter]]Copyright',
      '',
      'Copyright 2026. All rights reserved.',
      '',
      '[[Chapter]]First chapter',
      '',
      'The rain fell softly over the garden.',
      '',
      '[[Chapter]]Index',
      '',
      'Gardens, 1. Rivers, 2.'
    ].join('\n')
  );
  const chapters = page.getByTestId('chapter');
  await expect(chapters).toHaveCount(3);
  await expect(chapters.nth(0).getByRole('checkbox', { name: 'Narrate' })).not.toBeChecked();
  await expect(chapters.nth(1).getByRole('checkbox', { name: 'Narrate' })).toBeChecked();
  await expect(chapters.nth(2).getByRole('checkbox', { name: 'Narrate' })).not.toBeChecked();
  await expect(page.getByTestId('chapters-meta')).toHaveText('1 of 3 will be read');
  await expect(page.getByTestId('generate-preview')).toHaveCount(1);
  await expect(page.getByTestId('current-text')).toContainText('The rain fell softly');
});

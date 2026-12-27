import { expect, test } from '@playwright/test';
import { pasteBook, recordingState } from './screens';

test('an interrupted book waits for startup recovery before it can be played', async ({ page }) => {
  await page.goto('/');
  await pasteBook(page, 'A small book can survive an interrupted session.');
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('pandrator');
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    const project = await new Promise<{ id: string }>((resolve) => {
      const request = db.transaction('projects').objectStore('projects').getAll();
      request.onsuccess = () => resolve(request.result[0]);
    });
    const tx = db.transaction('jobs', 'readwrite');
    tx.objectStore('jobs').put({
      id: `job-${project.id}`,
      projectId: project.id,
      runToken: 'interrupted-test',
      state: 'running',
      manifestSegmentIds: [],
      desiredSettings: { voice: 'af_heart', speed: 1, quality: 'auto' },
      progress: { total: 1, completed: 0, completedSamples: 0, failed: 0 },
      createdAt: Date.now(),
      updatedAt: Date.now()
    });
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  });
  // Delay real reconciliation, then release it explicitly: deterministic race coverage.
  await page.addInitScript(() => {
    const scope = window as unknown as { releaseRecovery: () => void };
    const gate = new Promise<void>((resolve) => {
      scope.releaseRecovery = resolve;
    });
    const query = navigator.locks.query.bind(navigator.locks);
    navigator.locks.query = async () => {
      await gate;
      return query();
    };
  });
  await page.goto('/');
  await page.reload();
  await expect(page.getByText('Restoring saved progress…')).toBeVisible();
  await expect(page.getByTestId('play')).toHaveCount(0);
  await page.evaluate(() =>
    (window as unknown as { releaseRecovery: () => void }).releaseRecovery()
  );
  await expect(recordingState(page, 'empty')).toBeVisible();
  await expect(page.getByTestId('convert')).toBeEnabled();
});

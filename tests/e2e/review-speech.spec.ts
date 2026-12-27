import { pasteBook, readStore, recordingState, saveAs } from './screens';
import { expect, test } from '@playwright/test';

test('single preview voice and speed agree between preview and recording', async ({ page }) => {
  test.setTimeout(300_000);
  await page.addInitScript(() => {
    const scope = window as unknown as {
      speechRequests: unknown[];
      speechLoads: number[];
      ttsWorkers: number;
    };
    scope.speechRequests = [];
    scope.speechLoads = [];
    scope.ttsWorkers = 0;
    const warmUps = new Set<string>();
    const OriginalWorker = window.Worker;
    window.Worker = class extends OriginalWorker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        if (options?.name === 'pandrator-tts') scope.ttsWorkers++;
        this.addEventListener('message', ({ data }) => {
          if (data?.type === 'synth-result' && !warmUps.has(data.requestId))
            scope.speechLoads.push(data.result.engineLoadMs);
        });
      }
      override postMessage(
        message: unknown,
        options?: StructuredSerializeOptions | Transferable[]
      ) {
        const request = message as { type?: string; runToken?: string; requestId: string };
        // Loading the voice ahead of time speaks one word of its own.
        if (request?.runToken === 'warm-up') warmUps.add(request.requestId);
        else if (request?.type === 'synthesize') scope.speechRequests.push(message);
        if (Array.isArray(options)) super.postMessage(message, options);
        else super.postMessage(message, options);
      }
    };
  });
  await page.goto('/');
  await pasteBook(page, 'Hello Alice, welcome to the garden.');
  const text = 'Hello Alice, welcome to the garden.';
  await expect(page.getByTestId('current-text')).toHaveText(text);
  // The labels wrap their menus, so their text also contains every option.
  const menu = (label: RegExp) => page.locator('label', { hasText: label }).locator('select');
  await menu(/^\s*Voice/).selectOption('af_bella');
  await page.getByText('Advanced', { exact: true }).click();
  await menu(/^\s*Engine/).selectOption('wasm-q8');
  await page.getByLabel('Speed', { exact: true }).fill('1');
  await page.getByLabel('Speed', { exact: true }).blur();
  await page.getByTestId('generate-preview').click();
  await expect(page.getByTestId('tts-audio')).toBeVisible({ timeout: 120_000 });
  const duration = async () =>
    page.getByTestId('tts-audio').evaluate((element) => (element as HTMLAudioElement).duration);
  await expect.poll(duration).toBeGreaterThan(0);
  const normalDuration = await duration();
  await page.getByLabel('Speed', { exact: true }).fill('1.75');
  await page.getByLabel('Speed', { exact: true }).blur();
  await expect(page.getByTestId('tts-audio')).toHaveCount(0);
  await page.getByTestId('generate-preview').click();
  await expect(page.getByTestId('tts-audio')).toBeVisible({ timeout: 120_000 });
  await expect.poll(duration).toBeGreaterThan(0);
  expect(await duration()).toBeLessThan(normalDuration * 0.85);
  await saveAs(page, 'wav');
  await expect(page.getByTestId('recording-token-rate')).toContainText(
    /\d+\.\d+\s*Kokoro tokens\/s/
  );
  await expect(page.getByTestId('recording-token-rate')).not.toContainText('—');
  const requests = await page.evaluate(
    () => (window as unknown as { speechRequests: Record<string, unknown>[] }).speechRequests
  );
  expect(requests).toHaveLength(3);
  const reuse = await page.evaluate(() => {
    const scope = window as unknown as { speechLoads: number[]; ttsWorkers: number };
    return { loads: scope.speechLoads, workers: scope.ttsWorkers };
  });
  expect(reuse.workers).toBe(1);
  expect(reuse.loads.slice(1)).toEqual([0, 0]);
  for (const request of requests)
    expect(request).toMatchObject({ text, voice: 'af_bella', preferDevice: 'wasm' });
  expect(requests.map((r) => r.speed)).toEqual([1, 1.75, 1.75]);
  const takes = await readStore(page, 'takes');
  expect(takes).toEqual([
    expect.objectContaining({ voice: 'af_bella', speed: 1.75, state: 'ready' })
  ]);
  // Saving after a settings change must select the new speech, and keep the
  // earlier recording for later use.
  await page.getByLabel('Speed', { exact: true }).fill('1');
  await page.getByLabel('Speed', { exact: true }).blur();
  await expect(recordingState(page, 'empty')).toBeVisible();
  await saveAs(page, 'wav');
  const updated = await readStore(page, 'takes');
  const selections = await readStore(page, 'selections');
  expect(updated).toHaveLength(2);
  expect(updated.find((t) => t.id === selections[0].takeId)?.speed).toBe(1);
  await page.getByLabel('Speed', { exact: true }).fill('1.75');
  await page.getByLabel('Speed', { exact: true }).blur();
  await expect(recordingState(page, 'complete')).toBeVisible();
  await saveAs(page, 'wav');
  await expect.poll(async () => (await readStore(page, 'selections'))[0]?.takeId).toBe(takes[0].id);
  expect(await readStore(page, 'takes')).toHaveLength(2);
  await page.reload();
  await expect(page.getByLabel('Speed', { exact: true })).toHaveValue('1.75');
  await expect(recordingState(page, 'complete')).toBeVisible();
});

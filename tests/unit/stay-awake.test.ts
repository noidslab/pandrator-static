import { afterEach, expect, it, vi } from 'vitest';
import { stayAwake } from '../../src/lib/util/stay-awake';

afterEach(() => vi.unstubAllGlobals());

it('holds the screen on while working, and again after the tab was hidden', async () => {
  const release = vi.fn(async () => {});
  const request = vi.fn(async () => ({ release }));
  const page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  vi.stubGlobal('document', page);
  vi.stubGlobal('navigator', { wakeLock: { request } });
  let finish!: (value: string) => void;
  const work = stayAwake(() => new Promise<string>((resolve) => (finish = resolve)));
  expect(request).toHaveBeenCalledTimes(1);
  page.visibilityState = 'hidden';
  page.dispatchEvent(new Event('visibilitychange'));
  expect(request).toHaveBeenCalledTimes(1);
  page.visibilityState = 'visible';
  page.dispatchEvent(new Event('visibilitychange'));
  expect(request).toHaveBeenCalledTimes(2);
  await Promise.resolve();
  finish('done');
  expect(await work).toBe('done');
  expect(release).toHaveBeenCalledTimes(1);
  page.dispatchEvent(new Event('visibilitychange'));
  expect(request).toHaveBeenCalledTimes(2);
});

it('works without the feature, and passes errors on', async () => {
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
  vi.stubGlobal('navigator', {});
  expect(await stayAwake(async () => 1)).toBe(1);
  await expect(stayAwake(() => Promise.reject(new Error('no')))).rejects.toThrow('no');
});

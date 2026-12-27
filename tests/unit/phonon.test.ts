/** Phonon adapter: text clean-up, speaking speed and how its runtime is driven. */
import { describe, expect, it, vi } from 'vitest';
import { loadLocalPhonon, paceForSpeed, type PhononRuntime } from '../../src/lib/tts/local-phonon';
import { preparePhononText } from '../../src/lib/tts/phonon-text';
import { wakeReadbacks } from '../../src/lib/tts/webgpu/wake-readbacks.mjs';
import { engineForVoice, speedFor } from '../../src/lib/tts/voices';

describe('text for Phonon', () => {
  it.each([
    ['_So_ he said, and/or not.', 'So he said, and or not.'],
    ['At 10:30, 10:05 a.m. or 9:00.', "At 10 30, 10 oh 5 a.m. or 9 o'clock."],
    ['9:00 pm in 1:2:3', '9 pm in 1:2:3'],
    ['naïve café Æsop, Brontë, Élan', 'naive café Aesop, Bronte, Elan'],
    ['* * *', ''],
    ['Chapter 1', 'Chapter 1']
  ])('%s', (input, spoken) => {
    expect(preparePhononText(input)).toBe(spoken);
  });

  it('keeps the voice up where a passage stops mid-sentence', () => {
    expect(preparePhononText('He waited —')).toBe('He waited,"');
    expect(preparePhononText('He waited;')).toBe('He waited,"');
    expect(preparePhononText('and on '.repeat(30))).toMatch(/and on,"$/);
    expect(preparePhononText('He waited.')).toBe('He waited.');
  });
});

it('maps speed to the pace the model understands, within what it can do', () => {
  expect(paceForSpeed(1)).toBe(0);
  expect(paceForSpeed(1.2)).toBeCloseTo(-0.225);
  expect(paceForSpeed(0.5)).toBe(paceForSpeed(0.8));
  expect(paceForSpeed(2)).toBe(paceForSpeed(1.4));
  expect(speedFor('ph_hugh', 2)).toBe(1.4);
  expect(speedFor('af_heart', 2)).toBe(2);
  expect(engineForVoice('ph_hugh')).toBe('phonon');
});

it('starts once per speed, from this site only, and gives new readings', async () => {
  const stream = vi.fn(() => ({
    async *[Symbol.asyncIterator]() {
      yield new Float32Array(6).fill(0.1);
      yield new Float32Array(4).fill(0.2);
    },
    done: Promise.resolve({ gpuMs: 5 })
  }));
  const dispose = vi.fn();
  const load = vi.fn(async (options: { onProgress?: (p: object) => void }) => {
    options.onProgress?.({ file: 'tokenizer', loaded: 5, total: 5 });
    options.onProgress?.({ file: 'weights', loaded: 40, total: null });
    return { stream, dispose, sampleRate: 24_000 };
  });
  const progress: number[][] = [];
  const imported: string[] = [];
  const seeds = [0.25, 0.5, 0.75];
  const engine = await loadLocalPhonon('https://site.test/app/', {
    device: 'webgpu',
    voice: 'ph_hugh',
    speed: 1,
    workerUrl: 'https://site.test/app/assets/phonon.worker.js',
    modelBytes: 100,
    onProgress: (...values) => progress.push(values),
    importRuntime: async (url) => {
      imported.push(url);
      return { PhononTTS: { load } } as unknown as PhononRuntime;
    },
    random: () => seeds.shift()!
  });
  expect(progress).toEqual([[40, 100]]);

  const spoken = await engine.generate('Hello.', { voice: 'ph_hugh' });
  expect(spoken.sampling_rate).toBe(24_000);
  expect(Array.from(spoken.audio, (value) => value.toFixed(1)).join()).toBe(
    '0.1,0.1,0.1,0.1,0.1,0.1,0.2,0.2,0.2,0.2'
  );
  await engine.generate('Hello.', { voice: 'ph_delia' });
  expect(load).toHaveBeenCalledTimes(1);
  expect(stream.mock.calls).toEqual([
    ['Hello.', { voice: 'hugh', seed: 2 ** 30 }],
    ['Hello.', { voice: 'delia', seed: 2 ** 31 }]
  ]);
  expect(engine.inputTokensProcessed).toBe(12);
  expect(engine.gpuMs).toBe(10);

  expect(await engine.generate('* * *', { voice: 'ph_hugh' })).toMatchObject({ silent: true });
  expect(stream).toHaveBeenCalledTimes(2);

  await engine.generate('Hello.', { voice: 'ph_hugh', speed: 1.4 });
  expect(dispose).toHaveBeenCalledTimes(1);
  expect(load.mock.calls[1][0]).toMatchObject({
    device: 'webgpu',
    cache: false,
    conditions: { duration_delta: -0.45 },
    voices: ['hugh']
  });
  const urls = [...imported, ...JSON.stringify(load.mock.calls).match(/https?:[^"]+/g)!];
  expect(urls.length).toBeGreaterThan(8);
  expect(urls.filter((url) => !url.startsWith('https://site.test/app/'))).toEqual([]);
  await engine.dispose();
  expect(dispose).toHaveBeenCalledTimes(2);
});

it('keeps waking Firefox while a GPU result is awaited, and stops after it', async () => {
  vi.useFakeTimers();
  try {
    const submit = vi.fn();
    const finish: (() => void)[] = [];
    const device = {
      queue: { submit },
      createBuffer: (_: { size: number; usage: number }) => ({
        mapAsync: () => new Promise<void>((done) => finish.push(done))
      })
    };
    wakeReadbacks(device);
    const read = device.createBuffer({ size: 4, usage: 1 });
    const first = read.mapAsync();
    const second = read.mapAsync();
    vi.advanceTimersByTime(20);
    expect(submit).toHaveBeenCalledTimes(5);
    finish[0]();
    await first;
    vi.advanceTimersByTime(20);
    expect(submit).toHaveBeenCalledTimes(10);
    finish[1]();
    await second;
    vi.advanceTimersByTime(1000);
    expect(submit).toHaveBeenCalledTimes(10);

    void read.mapAsync(); // A stalled GPU is not poked for ever.
    vi.advanceTimersByTime(60_000);
    expect(submit).toHaveBeenCalledTimes(510);
  } finally {
    vi.useRealTimers();
  }
});

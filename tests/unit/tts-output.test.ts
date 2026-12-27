import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TtsWorkerResponse } from '../../src/lib/tts/protocol';

const model = vi.hoisted(() => ({ generate: vi.fn() }));
vi.mock('../../src/lib/tts/local-kokoro', () => ({ loadLocalKokoro: async () => model }));
vi.mock('../../src/lib/tts/local-supertonic', () => ({ loadLocalSupertonic: async () => model }));
vi.mock('../../src/lib/assets/model-manifest', () => ({
  loadManifestsFor: async () => ({
    kokoro: { variants: ['fp32', 'q8'], files: [] },
    supertonic: null,
    phonon: null
  }),
  hasGpuWeights: () => true,
  requiredModelFiles: () => []
}));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('speech worker output validity', () => {
  it.each(['webgpu', 'wasm'] as const)('never publishes corrupted %s samples', async (device) => {
    const messages: TtsWorkerResponse[] = [];
    let listener: (event: MessageEvent) => void = () => {};
    vi.stubGlobal('self', {
      location: { origin: 'http://localhost' },
      postMessage: (message: TtsWorkerResponse) => messages.push(message)
    });
    vi.stubGlobal('addEventListener', (_type: string, handler: typeof listener) => {
      listener = handler;
    });
    vi.stubGlobal('navigator', { gpu: { requestAdapter: async () => ({}) } });
    vi.stubGlobal('fetch', async () => new Response('{}'));
    model.generate.mockResolvedValue({
      audio: new Float32Array([0, 5338938.5, -1000000]),
      sampling_rate: 24000
    });
    await import('../../src/workers/tts.worker');
    listener({
      data: {
        type: 'synthesize',
        requestId: 'corrupt',
        projectId: 'p',
        runToken: 'r',
        text: 'eyo whats up buddy bopy.',
        voice: 'af_heart',
        speed: 1.5,
        preferDevice: device
      }
    } as MessageEvent);
    await vi.waitFor(() => expect(messages.some((m) => m.type === 'synth-error')).toBe(true));
    expect(model.generate).toHaveBeenCalledWith('eyo whats up buddy bopy.', {
      voice: 'af_heart',
      speed: 1.5
    });
    expect(messages.some((m) => m.type === 'synth-result')).toBe(false);
    expect(messages.at(-1)).toMatchObject({
      type: 'synth-error',
      errorType: device === 'webgpu' ? 'engine-state-corrupted' : 'Error',
      error: expect.stringContaining('refusing to normalize corrupted output')
    });
  });

  it('keeps the silence of a passage with nothing to read, and passes on the note', async () => {
    const messages: TtsWorkerResponse[] = [];
    let listener: (event: MessageEvent) => void = () => {};
    vi.stubGlobal('self', {
      location: { origin: 'http://localhost' },
      postMessage: (message: TtsWorkerResponse) => messages.push(message)
    });
    vi.stubGlobal('addEventListener', (_type: string, handler: typeof listener) => {
      listener = handler;
    });
    model.generate.mockResolvedValue({
      audio: new Float32Array(7200),
      sampling_rate: 24000,
      silent: true,
      note: '3 characters this voice cannot read were skipped'
    });
    await import('../../src/workers/tts.worker');
    listener({
      data: {
        type: 'synthesize',
        requestId: 'quiet',
        projectId: 'p',
        runToken: 'r',
        text: '* * *',
        voice: 'st_f1',
        preferDevice: 'wasm'
      }
    } as MessageEvent);
    await vi.waitFor(() => expect(messages.some((m) => m.type === 'synth-result')).toBe(true));
    const done = messages.find((m) => m.type === 'synth-result')!;
    expect(done.result.pcm).toHaveLength(7200);
    expect(done.result.backendNote).toContain('cannot read');
  });
});

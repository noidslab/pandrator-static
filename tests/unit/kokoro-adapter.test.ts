import { afterEach, describe, expect, it, vi } from 'vitest';
import { env, Tensor } from '@huggingface/transformers';
import { KokoroTTS } from 'kokoro-js';
import { configureLocalRuntime, LocalKokoro } from '../../src/lib/tts/local-kokoro';

afterEach(() => vi.unstubAllGlobals());

function engine() {
  const model = vi.fn(async () => ({ waveform: { data: new Float32Array([0.1, -0.1]) } }));
  const base = new KokoroTTS(
    model as unknown as KokoroTTS['model'],
    (() => {}) as unknown as KokoroTTS['tokenizer']
  );
  return { model, tts: new LocalKokoro(base, 'https://example.test/books/') };
}

function input(count: number) {
  return new Tensor('int64', new BigInt64Array(count), [1, count]);
}

describe('public Kokoro local adapter', () => {
  it('configures local-only models, one persistent cache owner and staged runtime', () => {
    configureLocalRuntime('https://example.test/books/');
    expect(env.allowLocalModels).toBe(true);
    expect(env.allowRemoteModels).toBe(false);
    expect(env.useBrowserCache).toBe(false);
    expect(env.useFSCache).toBe(false);
    expect(env.localModelPath).toBe('https://example.test/books/');
    expect(env.backends.onnx.wasm!.wasmPaths).toBe('https://example.test/books/models/kokoro/ort/');
  });

  it('uses the correct style row and reuses the local voice without a second fetch', async () => {
    const rows = new Float32Array(510 * 256);
    for (let row = 0; row < 510; row++) rows.fill(row, row * 256, (row + 1) * 256);
    const fetch = vi.fn(async () => new Response(rows.buffer));
    vi.stubGlobal('fetch', fetch);
    const { model, tts } = engine();
    const audio = await tts.generate_from_ids(input(12), { voice: 'af_heart', speed: 1.25 });
    expect(fetch).toHaveBeenCalledWith(
      'https://example.test/books/models/kokoro/voices/af_heart.bin'
    );
    expect(audio.sampling_rate).toBe(24_000);
    expect(audio.audio.length).toBe(2);
    expect(tts.inputTokensProcessed).toBe(12);
    const feeds = model.mock.calls[0] as unknown as [{ style: Tensor; speed: Tensor }];
    expect(Array.from(feeds[0].style.data)).toEqual(Array(256).fill(10));
    expect(Array.from(feeds[0].speed.data)).toEqual([1.25]);
    await tts.generate_from_ids(input(512));
    expect(fetch).toHaveBeenCalledTimes(1);
    await expect(tts.generate_from_ids(input(513))).rejects.toThrow('no text was truncated');
    expect(model).toHaveBeenCalledTimes(2);
    expect(tts.inputTokensProcessed).toBe(524);
  });

  it('does not cache failed or incomplete voices and rejects unknown names before fetching', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response('', { status: 503 }))
      .mockResolvedValueOnce(new Response(new Float32Array(2).buffer))
      .mockResolvedValueOnce(new Response(new Float32Array(510 * 256).buffer));
    vi.stubGlobal('fetch', fetch);
    const { tts } = engine();
    await expect(tts.generate_from_ids(input(10))).rejects.toThrow('503');
    await expect(tts.generate_from_ids(input(10))).rejects.toThrow('Invalid voice data');
    await tts.generate_from_ids(input(10));
    await expect(
      tts.generate_from_ids(input(10), { voice: '../unknown' as 'af_heart' })
    ).rejects.toThrow('Unknown voice');
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(tts.inputTokensProcessed).toBe(10);
  });
});

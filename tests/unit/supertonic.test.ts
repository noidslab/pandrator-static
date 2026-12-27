/** Supertonic adapter: text clean-up, resampling and the four-model call sequence. */
import { describe, expect, it } from 'vitest';
import { Tensor, type InferenceSession } from 'onnxruntime-web';
import { segmentSignature } from '../../src/lib/jobs/manifest';
import { LocalSupertonic } from '../../src/lib/tts/local-supertonic';
import { resample } from '../../src/lib/tts/resample';
import { prepareSupertonicText, splitForSupertonic } from '../../src/lib/tts/supertonic-text';

const READABLE = ' !"$%&\'()*+,-./0123456789:;<>?~\u0300\u0301\u0308';
const supports = (code: number): boolean => {
  const char = String.fromCharCode(code);
  return /[A-Za-z]/.test(char) || READABLE.includes(char);
};
const prepare = (text: string) => prepareSupertonicText(text, supports);

describe('text preparation', () => {
  it.each([
    ['“Don’t,” she said—twice…', '"Don\'t," she said-twice...'],
    ['Café [12] at 5 | 6', 'Cafe\u0301 12 at 5 6.'],
    ['Write to a@b.c', 'Write to a at b.c.'],
    ['Encyclopædia Ægir, Straße', 'Encyclopaedia Aegir, Strasse.'],
    ['Wait , what ?', 'Wait, what?'],
    ['(_Kept in shorthand._).', '(Kept in shorthand.)'],
    ['_Bistritz._--Left Munich at 8:35 P. M., late', 'Bistritz. - Left Munich at 8:35 PM, late.'],
    ['good but thirsty. (_Mem._, get recipe.)', 'good but thirsty. (Mem, get recipe.)'],
    ['It is *so* late, 2*3', 'It is so late, 2*3.']
  ])('%s', (input, expected) => {
    expect(prepare(input)).toEqual({ text: expected, skipped: 0 });
  });

  it('ends a heading with a full stop but text cut mid-sentence with a comma', () => {
    expect(prepare('Chapter One').text).toBe('Chapter One.');
    const cut = `${'and so it went on '.repeat(12)}until the`;
    expect(prepare(cut).text.endsWith('until the,')).toBe(true);
  });

  it('counts letters it cannot read instead of passing on invalid ids', () => {
    expect(prepare('He wrote λόγος here.')).toEqual({ text: 'He wrote here.', skipped: 5 });
    expect(prepare('* * *')).toEqual({ text: '', skipped: 0 });
    expect(prepare('λόγος').text).toBe('');
  });

  it('splits long text at sentence ends, loses nothing and always makes progress', () => {
    const sentence = 'The quick brown fox jumps over the lazy dog near the river. ';
    const parts = splitForSupertonic(sentence.repeat(12).trim());
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((part) => part.length <= 300 && part.endsWith('.'))).toBe(true);
    expect(parts.join(' ')).toBe(sentence.repeat(12).trim());
    expect(splitForSupertonic('x'.repeat(700)).map((part) => part.length)).toEqual([300, 300, 100]);
  });
});

describe('resampling 44.1 kHz to 24 kHz', () => {
  const tone = (hz: number): Float32Array =>
    Float32Array.from({ length: 44_100 }, (_, i) => Math.sin((2 * Math.PI * hz * i) / 44_100));
  const middle = (pcm: Float32Array): Float32Array => pcm.subarray(2_000, pcm.length - 2_000);
  const rms = (pcm: Float32Array): number =>
    Math.sqrt(pcm.reduce((sum, x) => sum + x * x, 0) / pcm.length);

  it('keeps length, pitch, level and timing of speech frequencies', () => {
    for (const hz of [100, 1_000, 8_000]) {
      const output = resample(tone(hz), 44_100, 24_000);
      expect(output).toHaveLength(24_000);
      const error = output.map((x, i) => x - Math.sin((2 * Math.PI * hz * i) / 24_000));
      expect(rms(middle(error))).toBeLessThan(0.002);
    }
  });

  it('removes what 24 kHz cannot hold instead of folding it back as noise', () => {
    for (const hz of [13_000, 16_000, 20_000]) {
      expect(rms(middle(resample(tone(hz), 44_100, 24_000)))).toBeLessThan(0.002);
    }
  });
});

describe('model call sequence', () => {
  const ids = Array.from({ length: 128 }, (_, code) => (supports(code) ? code : -1));

  function build(seconds = 1, level = 0.5) {
    const calls: { model: string; feeds: Record<string, Tensor> }[] = [];
    /** Copied when used: the engine frees each step's input afterwards. */
    const noises: Float32Array[] = [];
    const session = (model: string, run: (feeds: Record<string, Tensor>) => object) => ({
      run: async (feeds: Record<string, Tensor>) => {
        calls.push({ model, feeds });
        if (feeds.noisy_latent)
          noises.push(Float32Array.from(feeds.noisy_latent.data as Float32Array));
        return run(feeds);
      },
      release: async () => void calls.push({ model: `release ${model}`, feeds: {} })
    });
    const tensor = (dims: readonly number[], value = 0): Tensor =>
      new Tensor('float32', new Float32Array(dims.reduce((a, b) => a * b)).fill(value), dims);
    /** Later rows of a batch last longer: 1x, 2x, 3x the given duration. */
    const durations = (count: number): Tensor =>
      new Tensor(
        'float32',
        Float32Array.from({ length: count }, (_, row) => seconds * (row + 1)),
        [count]
      );
    const engine = new LocalSupertonic(
      '/',
      {
        duration_predictor: session('duration', (f) => ({
          duration: durations(f.text_ids.dims[0])
        })),
        text_encoder: session('text', (f) => ({
          text_emb: tensor([f.text_ids.dims[0], 256, f.text_ids.dims[1]])
        })),
        vector_estimator: session('refine', (f) => ({
          denoised_latent: tensor(f.noisy_latent.dims)
        })),
        vocoder: session('decode', (f) => ({
          wav_tts: tensor([f.latent.dims[0], f.latent.dims[2] * 3072], level)
        }))
      } as unknown as ConstructorParameters<typeof LocalSupertonic>[1] &
        Record<string, InferenceSession>,
      ids,
      () => 0.5
    );
    const style = {
      style_ttl: { data: [Array.from({ length: 50 }, () => new Array(256).fill(0))] },
      style_dp: { data: [Array.from({ length: 8 }, () => new Array(16).fill(0))] }
    };
    const realFetch = globalThis.fetch;
    const speakAll = async (texts: string[], speed?: number) => {
      globalThis.fetch = (async () => new Response(JSON.stringify(style))) as typeof fetch;
      try {
        return await engine.generateAll(texts, { voice: 'st_f1', speed });
      } finally {
        globalThis.fetch = realFetch;
      }
    };
    const speak = async (text: string, speed?: number) => (await speakAll([text], speed))[0];
    return { engine, calls, noises, speak, speakAll };
  }

  it('runs duration, text, eight refinements and the decoder, then cuts to the duration', async () => {
    const { engine, calls, speak } = build();
    const result = await speak('Hello there.');
    expect(calls.map((call) => call.model)).toEqual([
      'duration',
      'text',
      ...new Array(8).fill('refine'),
      'decode'
    ]);
    expect(calls[2].feeds.noisy_latent.dims).toEqual([1, 144, 15]); // 44100 / 3072, rounded up
    expect(calls.slice(2, 10).map((call) => call.feeds.current_step.data[0])).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7
    ]);
    const spoken = String.fromCharCode(...Array.from(calls[0].feeds.text_ids.data, Number));
    expect(spoken).toBe('<en>Hello there.</en>');
    expect(result.sampling_rate).toBe(24_000);
    expect(result.audio).toHaveLength(24_000);
    expect(result.audio[12_000]).toBeCloseTo(0.65, 2); // 0.5 raised to Kokoro's loudness
    expect(engine.inputTokensProcessed).toBe(spoken.length);
    await engine.dispose();
    expect(calls.filter((call) => call.model.startsWith('release'))).toHaveLength(4);
  });

  it('speaks several passages in one pass, padded and masked, in order', async () => {
    const { calls, noises, speakAll } = build();
    const results = await speakAll(['Hi.', '* * *', 'A longer passage.']);
    expect(calls.map((call) => call.model)).toHaveLength(11); // same as for one passage
    expect(results.map((result) => result.audio.length)).toEqual([24_000, 7_200, 48_000]);
    expect(results.map((result) => Boolean(result.silent))).toEqual([false, true, false]);
    const { text_ids, text_mask } = calls[0].feeds;
    const width = '<en>A longer passage.</en>'.length;
    expect(text_ids.dims).toEqual([2, width]);
    expect(Array.from(text_mask.data as Float32Array).reduce((a, b) => a + b)).toBe(
      '<en>Hi.</en>'.length + width
    );
    const { noisy_latent, latent_mask, style_ttl } = calls[2].feeds;
    expect(style_ttl.dims).toEqual([2, 50, 256]);
    expect(noisy_latent.dims).toEqual([2, 144, 29]);
    const mask = latent_mask.data as Float32Array;
    expect([mask[14], mask[15], mask[28], mask[29 + 28]]).toEqual([1, 0, 0, 1]);
    const [noise] = noises;
    expect([noise[14] !== 0, noise[15]]).toEqual([true, 0]);
    // More passages than one pass holds are split, without losing any.
    const many = build();
    expect(await many.speakAll(new Array(6).fill('Hello.'))).toHaveLength(6);
    expect(many.calls.filter((call) => call.model === 'decode')).toHaveLength(2);
  });

  it('raises a loud passage less, so it never clips', async () => {
    const { audio } = await build(1, 0.9).speak('Hello there.');
    expect(audio.reduce((most, sample) => Math.max(most, Math.abs(sample)), 0)).toBeCloseTo(
      0.99,
      3
    );
  });

  it('speed shortens the passage', async () => {
    expect((await build().speak('Hello there.', 2)).audio).toHaveLength(12_000);
  });

  it('returns marked silence when nothing can be read, and reports skipped letters', async () => {
    const quiet = build();
    expect(await quiet.speak('* * *')).toMatchObject({ silent: true });
    expect(quiet.calls).toHaveLength(0);
    expect((await build().speak('He wrote λόγος here.')).note).toMatch(/^5 characters/);
  });

  it('rejects an invalid duration', async () => {
    await expect(build(Number.NaN).speak('Hello.')).rejects.toThrow('invalid duration');
  });
});

it('saved audio of one engine survives a model update of the other', () => {
  const segment = { speechText: 'Hello.', textRevision: 1, pronunciationRevision: 0 };
  const sign = (voice: string, modelRevision: string): string =>
    segmentSignature(
      segment,
      { voice, speed: 1, quality: 'auto' },
      { modelId: 'kokoro', modelRevision }
    );
  expect(sign('st_f1', 'old')).toBe(sign('st_f1', 'new'));
  expect(sign('af_heart', 'old')).not.toBe(sign('af_heart', 'new'));
  expect(sign('st_f1', 'old')).not.toBe(sign('st_f2', 'old'));
});

import { fileURLToPath } from 'node:url';
import { AutoTokenizer } from '@huggingface/transformers';
import { beforeAll, describe, expect, it } from 'vitest';
import { checkedTokenizer, configureLocalRuntime } from '../../src/lib/tts/local-kokoro';

/** Character budgets cannot bound expanded phonemes. Exercise the actual staged
 * tokenizer so an upstream truncation default cannot silently lose narration. */
describe('Kokoro token limit', () => {
  let tokenizer: Awaited<ReturnType<typeof AutoTokenizer.from_pretrained>>;
  beforeAll(async () => {
    configureLocalRuntime(fileURLToPath(new URL('../../public/', import.meta.url)));
    tokenizer = await AutoTokenizer.from_pretrained('models/kokoro');
  });

  it('preserves normal tokenization byte for byte', () => {
    const text = 'həlˈoʊ wˈɜːld';
    const expected = tokenizer(text, { truncation: false }).input_ids;
    const actual = checkedTokenizer(tokenizer)(text, { truncation: true }).input_ids;
    expect(actual.dims).toEqual(expected.dims);
    expect(actual.data).toEqual(expected.data);
  });

  it('rejects an overlong token stream even when the caller requests truncation', () => {
    const text = 'ɑ '.repeat(600);
    expect(tokenizer(text, { truncation: false }).input_ids.dims.at(-1)).toBeGreaterThan(512);
    expect(() => checkedTokenizer(tokenizer)(text, { truncation: true })).toThrow(
      'Split this segment'
    );
  });
});

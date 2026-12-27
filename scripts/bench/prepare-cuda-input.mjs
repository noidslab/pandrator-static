// Capture the exact public Kokoro preprocessing output without running inference.
import { writeFileSync } from 'node:fs';
import { AutoTokenizer, env } from '@huggingface/transformers';
import { KokoroTTS } from 'kokoro-js';
import { fileURLToPath } from 'node:url';
env.allowRemoteModels = false;
env.localModelPath = fileURLToPath(new URL('../../public/', import.meta.url));
const tokenizer = await AutoTokenizer.from_pretrained('models/kokoro');
const text =
  'The rain had stopped by morning. A narrow path led through the garden. The birds were already singing, and the windows shone in the sun.';
const engine = new KokoroTTS(null, tokenizer);
engine.generate_from_ids = async (input) => {
  const result = {
    text,
    inputIds: Array.from(input.data, Number),
    dims: input.dims,
    voice: 'af_heart',
    speed: 1
  };
  writeFileSync('bench-results/cuda-input.json', JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ characters: text.length, tokens: result.inputIds.length }));
};
await engine.generate(text, { voice: 'af_heart', speed: 1 });

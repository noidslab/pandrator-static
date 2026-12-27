// Tiny, local-only text fixtures for the opt-in shader validation.
import { writeFileSync } from 'node:fs';
import { AutoTokenizer, env } from '@huggingface/transformers';
import { KokoroTTS } from 'kokoro-js';
import { fileURLToPath } from 'node:url';
env.allowRemoteModels = false;
env.localModelPath = fileURLToPath(new URL('../../public/', import.meta.url));
const tokenizer = await AutoTokenizer.from_pretrained('models/kokoro');
const engine = new KokoroTTS(null, tokenizer);
engine.generate_from_ids = async (input) => Array.from(input.data, Number);
const cases = [
  { name: 'short', voice: 'af_heart', text: 'Hey, what is up, buddy?' },
  {
    name: 'male',
    voice: 'am_michael',
    text: 'At seven thirty, Michael opened the door. "Is anyone here?" he asked.'
  },
  {
    name: 'paragraph',
    voice: 'af_heart',
    text: 'By the time the last train arrived, the station was almost empty. Eleanor folded her newspaper, picked up the little blue suitcase, and walked toward the platform. Somewhere beyond the lights, a dog barked twice. Then everything was quiet again.'
  }
];
for (const c of cases) c.inputIds = await engine.generate(c.text, { voice: c.voice, speed: 1 });
writeFileSync('tests/fixtures/lstm-validation-inputs.json', JSON.stringify(cases, null, 2) + '\n');
console.log(cases.map((c) => ({ name: c.name, voice: c.voice, tokens: c.inputIds.length })));

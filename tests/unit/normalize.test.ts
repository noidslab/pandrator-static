import { describe, expect, it } from 'vitest';
import { normalizeForSpeech, romanToNumber } from '../../src/lib/tts/normalize';

describe('spoken form of book text', () => {
  it.each([
    // Roman numerals
    ['CHAPTER XIV', 'CHAPTER 14'],
    ['Chapter I. The Door', 'Chapter 1. The Door'],
    ['Book I of the saga', 'Book 1 of the saga'],
    ['XIV. The Return', '14. The Return'],
    ['VII', '7'],
    ['Henry VIII had six wives.', 'Henry the eighth had six wives.'],
    ['Louis XVI’s court', 'Louis the sixteenth’s court'],
    ['World War II began.', 'World War 2 began.'],
    // Titles and abbreviations
    ['St. James St. was empty.', 'Saint James Street was empty.'],
    ['He lived on Baker St.', 'He lived on Baker Street.'],
    [
      'Prof. Gray lived with Capt. Ames on Baker St.',
      'Professor Gray lived with Captain Ames on Baker Street.'
    ],
    ['I met John Smith Jr.', 'I met John Smith Junior.'],
    ['Prof. Moriarty met Capt. Nemo.', 'Professor Moriarty met Captain Nemo.'],
    ['Lt. Dan and Sgt. Pepper', 'Lieutenant Dan and Sergeant Pepper'],
    ['John Smith Jr. arrived.', 'John Smith Junior arrived.'],
    ['See No. 5 on p. 32, vol. 2.', 'See Number 5 on page 32, volume 2.'],
    ['i.e. the red one, e.g. this', 'that is the red one, for example this'],
    ['K2 vs. Everest', 'K2 versus Everest'],
    ['on Jan. 3rd', 'on January 3rd'],
    // Measures
    ['12 1/2 stone, 3½ miles, 1/4 cup', '12 and a half stone, 3 and a half miles, one quarter cup'],
    ['He was 5\'10" tall', 'He was 5 foot 10 tall'],
    ['at 20 °C, 1914–1918', 'at 20 degrees Celsius, 1914 to 1918'],
    // Grammar-dependent sounds
    ['He read the letter.', 'He red the letter.'],
    ['She quickly read it.', 'She quickly red it.'],
    ['a lead pipe', 'a led pipe'],
    ['Close the door.', 'Cloze the door.'],
    ['IT WAS US WHO DID IT', 'it WAS us WHO DID it']
  ])('%s → %s', (input, expected) => {
    expect(normalizeForSpeech(input)).toBe(expected);
  });

  it.each([
    'The part I liked best.',
    'In this chapter I explain it.',
    'Did he read it?',
    'She let him read; he can read.',
    'They read every night.',
    'He made it read well.',
    'They will lead the way.',
    'He stood close to the fire, so close the heat hurt.',
    'Malcolm X spoke.',
    'It happened near Mount St.',
    'In St.',
    'She bought a CD and a size XL shirt.',
    'He mixed a drink; the mix was CIVIL.',
    'It was the end of the st. and so on.',
    'I said no. 5 people left early, on 1/2/2020.',
    'We tell it to US citizens.',
    'Mr. Hyde and Dr. Jekyll paid $4.50 at 7:05 a.m. in 1886.'
  ])('leaves alone: %s', (text) => {
    expect(normalizeForSpeech(text)).toBe(text);
  });

  it('reads an IV drip as letters', () => {
    expect(normalizeForSpeech('The nurse checked the IV drip.')).toBe(
      'The nurse checked the I V drip.'
    );
  });

  it('is stable when applied twice', () => {
    const once = normalizeForSpeech('CHAPTER XIV. St. James St. He read 12 1/2 pp. 10–12.');
    expect(normalizeForSpeech(once)).toBe(once);
  });

  it('rejects malformed Roman numerals', () => {
    expect(romanToNumber('XIV')).toBe(14);
    expect(romanToNumber('MCMXCIX')).toBe(1999);
    expect(romanToNumber('IIII')).toBeNull();
    expect(romanToNumber('VX')).toBeNull();
  });
});

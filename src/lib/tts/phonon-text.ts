/**
 * Text preparation for Phonon. Its runtime already reads numbers, money, quotes
 * and dashes; these are the cases from real books that it gets wrong.
 */

/** Passages only stop mid-sentence when they reach the length limit. */
const CUT_OFF_CHARS = 120;
/** Accented letters the model knows. It would spell any other one out as bytes. */
const KNOWN_LETTERS = 'àáâãäåçèéêíñóôöøúüăđıłşšž';
const PLAIN_LETTERS: Record<string, string> = {
  Æ: 'Ae',
  æ: 'ae',
  Œ: 'Oe',
  œ: 'oe',
  ß: 'ss',
  Ø: 'O',
  Ł: 'L',
  Đ: 'D',
  Ð: 'D',
  ð: 'd',
  Þ: 'Th',
  þ: 'th'
};

function plainLetter(letter: string): string {
  if (KNOWN_LETTERS.includes(letter)) return letter;
  return PLAIN_LETTERS[letter] ?? letter.normalize('NFD').replace(/\p{M}/gu, '');
}

function clockTime(_match: string, hour: string, minutes: string, half = ''): string {
  if (minutes === '00') return half ? `${hour}${half}` : `${hour} o'clock`;
  return `${hour} ${minutes.replace(/^0/, 'oh ')}${half}`;
}

/** Empty when nothing can be read aloud, such as a row of asterisks between scenes. */
export function preparePhononText(input: string): string {
  const text = input
    .normalize('NFC')
    // Plain-text italics: _so_
    .replace(/_+/g, ' ')
    .replace(/\//g, ' ')
    .replace(/(?<![\d:])(\d{1,2}):([0-5]\d)(?![\d:])(\s*[ap]\.?\s?m\b)?/gi, clockTime)
    .replace(/[\u00c0-\u024f\u1e00-\u1eff]/g, plainLetter)
    .replace(/\s+/g, ' ')
    .replace(/ ([,.!?;:)])/g, '$1')
    .trim();
  if (!/[\p{L}\p{N}]/u.test(text)) return '';
  // The runtime ends every text in a full stop, and the voice drops as if the
  // sentence were over. It keeps a comma only in front of a closing quote, which
  // it then leaves out itself.
  const open = text.replace(/[\s,;:–—-]+$/, '');
  const goesOn = open !== text || (text.length > CUT_OFF_CHARS && /[\p{L}\p{N}]$/u.test(text));
  return goesOn ? `${open},"` : text;
}

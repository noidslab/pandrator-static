/**
 * Text preparation for Supertonic, which reads characters rather than phonemes.
 *
 * The clean-up rules follow the reference implementation (Supertone Inc., MIT:
 * https://github.com/supertone-inc/supertonic). Two things differ. Characters
 * the model has no entry for are removed and counted instead of being passed on
 * as invalid ids, and text cut off mid-sentence ends in a comma rather than a
 * full stop, so the voice does not drop as if the sentence were over.
 */
const MAX_CHARS = 300;
/** Passages only stop mid-sentence when they reach the length limit. */
const CUT_OFF_CHARS = 120;

const REPLACEMENTS: [RegExp, string][] = [
  [/[\u2010-\u2015\u2212]/g, '-'],
  // Plain-text italics: _so_ and *so*, but not the sign in 2*3.
  [/_+(?=[\p{L}\p{N}\p{P}])|(?<=[\p{L}\p{N}\p{P}])_+|(?<!\p{N})\*+|\*+(?!\p{N})/gu, ''],
  [/[_[\]|/#\\→←^{}]/g, ' '],
  [/\b([AaPp])\. ?[Mm]\b\.?/g, '$1M'],
  [/[“”„]/g, '"'],
  [/[‘’‚´`]/g, "'"],
  [/@/g, ' at '],
  [/=/g, ' equals '],
  [/\be\.g\.,/g, 'for example,'],
  [/\bi\.e\.,/g, 'that is,'],
  [/Æ/g, 'Ae'],
  [/æ/g, 'ae'],
  [/Œ/g, 'Oe'],
  [/ß/g, 'ss'],
  [/[Øø]/g, 'o'],
  [/[Łł]/g, 'l'],
  [/[ÐðĐđ]/g, 'd'],
  [/[Þþ]/g, 'th']
];

export interface PreparedText {
  text: string;
  /** Letters and digits the model cannot read; marks and symbols are not counted. */
  skipped: number;
}

/** `supports` answers whether the model has an entry for a UTF-16 code unit. */
export function prepareSupertonicText(
  input: string,
  supports: (code: number) => boolean
): PreparedText {
  let text = input.normalize('NFKD');
  for (const [pattern, value] of REPLACEMENTS) text = text.replace(pattern, value);
  let kept = '';
  let skipped = 0;
  let baseKept = false;
  for (const char of text) {
    const readable = char.length === 1 && supports(char.charCodeAt(0));
    if (/\p{M}/u.test(char)) {
      // Accents follow their letter: dropped with it, or alone if unsupported.
      if (readable && baseKept) kept += char;
      continue;
    }
    baseKept = readable;
    if (!readable && /[\p{L}\p{N}]/u.test(char)) skipped += 1;
    kept += readable ? char : ' ';
  }
  text = kept
    .replace(/\s+/g, ' ')
    .replace(/ ([,.!?;:)])/g, '$1')
    .replace(/\( /g, '(')
    .replace(/^-+ ?/, '')
    .replace(/-{2,}/g, ' - ')
    .replace(/\.,/g, ',')
    .replace(/([.!?]["')]+)\./g, '$1')
    .replace(/"{2,}/g, '"')
    .replace(/'{2,}/g, "'")
    .trim();
  if (!/[\p{L}\p{N}]/u.test(text)) return { text: '', skipped };
  if (!/[.!?;:,'")»]$/.test(text)) {
    text = `${text.replace(/[\s-]+$/, '')}${text.length > CUT_OFF_CHARS ? ',' : '.'}`;
  }
  return { text, skipped };
}

/** Split text the model would find too long, at the best break available. */
export function splitForSupertonic(text: string, limit = MAX_CHARS): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > limit) {
    const head = rest.slice(0, limit);
    const ends = [/^.*[.!?]["')]*(?= )/s, /^.*[,;:](?= )/s, /^.*(?= )/s];
    const cut = ends.map((end) => end.exec(head)?.[0].length ?? 0).find((n) => n > limit / 3);
    parts.push(rest.slice(0, cut ?? limit).trim());
    rest = rest.slice(cut ?? limit).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

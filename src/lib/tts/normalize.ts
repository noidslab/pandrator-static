/**
 * Spoken form of English narration text.
 *
 * Applied to every synthesis request (preview and generation) but never
 * stored: the book text, subtitles and user edits keep the author's spelling.
 * Upstream phonemization already handles years, money, times, "Mr." and
 * "Dr.". These rules cover what it reads wrongly in real books: Roman
 * numerals ("Chapter roman fourteen"), titles and abbreviations ("sunt.
 * James"), and a few words whose sound depends on grammar.
 *
 * Every rule needs unambiguous context. When in doubt, the text is left alone.
 */

const ROMAN = /^(?=[MDCLXVI])M{0,3}(CM|CD|D?C{0,3})(XC|XL|L?X{0,3})(IX|IV|V?I{0,3})$/;
const ROMAN_VALUES: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };

export function romanToNumber(text: string): number | null {
  if (!ROMAN.test(text)) return null;
  let total = 0;
  for (let i = 0; i < text.length; i += 1) {
    const value = ROMAN_VALUES[text[i]];
    total += value < (ROMAN_VALUES[text[i + 1]] ?? 0) ? -value : value;
  }
  return total;
}

const ORDINALS = (
  'zeroth first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth ' +
  'thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth twentieth ' +
  'twenty-first twenty-second twenty-third'
).split(' ');

/** "Henry VIII" is a person ("the eighth"); "Rocky II" and "World War II" are counts. */
const REGNAL = new Set(
  (
    'Alexander Alfonso Benedict Boniface Catherine Charles Christian Clement Constantine Darius ' +
    'Edward Elizabeth Ferdinand Francis Franz Frederick George Gregory Gustav Haakon Harald Henry ' +
    'Innocent Ivan James John Joseph Julius Karl Leo Leopold Louis Ludwig Margrethe Mary Mehmed ' +
    'Murad Napoleon Nicholas Olaf Otto Paul Pedro Peter Philip Pius Ptolemy Rameses Ramses Richard ' +
    'Robert Rudolf Selim Sigismund Theodore Tiberius Umberto Urban Victor Wilhelm William Xerxes'
  ).split(' ')
);

const SECTION_WORDS =
  'Chapter|Part|Book|Volume|Act|Scene|Section|Canto|Letter|Stave|Appendix|Article|Phase|Episode|Lesson|Figure|Table';
const AFTER_SECTION = new RegExp(`\\b(${SECTION_WORDS})(\\s+)([IVXLC]+)\\b(?!['’]\\w)`, 'gi');
const NAMED_NUMERAL = /\b(\p{Lu}[\p{L}]+)(\s+)([IVXL]{2,})\b(['’]s\b)?/gu;
const LEADING_NUMERAL = /^(\s*)([IVXL]{2,})(?=\.?\s*$|[.:]\s)/;
const ANY_NUMERAL = /(?<![\p{L}\p{N}.'’-])([IVX]{2,}|[IVXLCDM]{5,})(?![\p{L}\p{N}'’-])/gu;

function expandRomanNumerals(text: string): string {
  return text
    .replace(/\b(I\.?V\.?)(?=\s+(?:drips?|lines?|bags?|poles?|fluids?|needles?|tubes?)\b)/g, 'I V')
    .replace(
      AFTER_SECTION,
      (match, word: string, space: string, numeral: string, at: number, all: string) => {
        const value = romanToNumber(numeral);
        if (value === null) return match;
        if (numeral === 'I') {
          // "Chapter I." is a number; "the part I liked" is a pronoun.
          const rest = all.slice(at + match.length);
          const heading = /^\s*(?:$|[.:;,\-–—)\]\n])|^\s+of\b/.test(rest);
          if (!heading || !/^\p{Lu}/u.test(word)) return match;
        }
        return `${word}${space}${value}`;
      }
    )
    .replace(
      NAMED_NUMERAL,
      (match, name: string, space: string, numeral: string, possessive = '') => {
        const value = romanToNumber(numeral);
        if (value === null || !REGNAL.has(name)) return match;
        const ordinal = ORDINALS[value];
        return ordinal ? `${name}${space}the ${ordinal}${possessive}` : match;
      }
    )
    .replace(LEADING_NUMERAL, (match, space: string, numeral: string) => {
      const value = romanToNumber(numeral);
      return value === null ? match : `${space}${value}`;
    })
    .replace(ANY_NUMERAL, (match, numeral: string) => {
      const value = romanToNumber(numeral);
      return value === null ? match : String(value);
    });
}

/** Titles expand only before a capitalized name, so a sentence end is never eaten. */
const TITLES: Record<string, string> = {
  Prof: 'Professor',
  Capt: 'Captain',
  Col: 'Colonel',
  Gen: 'General',
  Maj: 'Major',
  Lt: 'Lieutenant',
  Sgt: 'Sergeant',
  Cpl: 'Corporal',
  Pvt: 'Private',
  Cmdr: 'Commander',
  Adm: 'Admiral',
  Rev: 'Reverend',
  Fr: 'Father',
  Gov: 'Governor',
  Sen: 'Senator',
  Rep: 'Representative',
  Hon: 'Honorable',
  Mt: 'Mount',
  Ft: 'Fort',
  St: 'Saint'
};
const TITLE = new RegExp(`\\b(${Object.keys(TITLES).join('|')})\\.(?=\\s+\\p{Lu})`, 'gu');
/** "St. James St. was empty", "Baker St." — a street follows its name. */
const STREET =
  /(?<!\p{L})(?!(?:In|At|On|To|Of|By|The|From|Near|For|And|But|With|Mount|Port|Fort|Sault|East|West|North|South)\s)(\p{Lu}[\p{L}'’]+|\d+(?:st|nd|rd|th))(\s+)St\.(?=\s*(?:$|[,;:!?)"”’]|\p{Ll}))/gu;

const MONTHS: Record<string, string> = {
  Jan: 'January',
  Feb: 'February',
  Mar: 'March',
  Apr: 'April',
  Jun: 'June',
  Jul: 'July',
  Aug: 'August',
  Sept: 'September',
  Sep: 'September',
  Oct: 'October',
  Nov: 'November',
  Dec: 'December'
};
const REFERENCES: Record<string, string> = {
  no: 'number',
  nos: 'numbers',
  p: 'page',
  pp: 'pages',
  vol: 'volume',
  vols: 'volumes',
  ch: 'chapter',
  fig: 'figure'
};

/** At the end of a passage an abbreviation's dot is also the full stop. */
function endsPassage(text: string, offset: number): string {
  return text.slice(offset).trim() === '' ? '.' : '';
}

function expandAbbreviations(text: string): string {
  return (
    text
      .replace(
        STREET,
        (match, name: string, space: string, at: number, all: string) =>
          `${name}${space}Street${endsPassage(all, at + match.length)}`
      )
      .replace(TITLE, (_match, title: string) => TITLES[title])
      .replace(
        /(\p{Lu}\p{L}+,?\s+)([JS])r\./gu,
        (match, name: string, kind: string, at: number, all: string) =>
          `${name}${kind === 'J' ? 'Junior' : 'Senior'}${endsPassage(all, at + match.length)}`
      )
      .replace(
        /\b(Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)\.(?=\s+\d)/g,
        (_m, month: string) => MONTHS[month]
      )
      // Lowercase "no. 5" may be a refusal followed by a new sentence.
      .replace(/\b(No|[Nn]os|[Pp]p?|[Vv]ols?|[Cc]h|[Ff]ig)\.\s*(?=\d)/g, (_m, key: string) => {
        const word = REFERENCES[key.toLowerCase()];
        return `${/^\p{Lu}/u.test(key) ? word[0].toUpperCase() + word.slice(1) : word} `;
      })
      .replace(/\bvs\.?(?=\s)/g, 'versus')
      .replace(/\b([Ii])\.\s?e\.(,?)/g, (_m, first: string, comma: string) =>
        first === 'I' ? `That is${comma}` : `that is${comma}`
      )
      .replace(/\b([Ee])\.\s?g\.(,?)/g, (_m, first: string, comma: string) =>
        first === 'E' ? `For example${comma}` : `for example${comma}`
      )
  );
}

const FRACTIONS: Record<string, [mixed: string, alone: string]> = {
  '1/2': ['a half', 'one half'],
  '1/4': ['a quarter', 'one quarter'],
  '3/4': ['three quarters', 'three quarters']
};
const FRACTION_GLYPHS: Record<string, string> = { '½': '1/2', '¼': '1/4', '¾': '3/4' };

function expandMeasures(text: string): string {
  return text
    .replace(/(\d?)([½¼¾])/g, (_m, digit: string, glyph: string) =>
      digit ? `${digit} ${FRACTION_GLYPHS[glyph]}` : FRACTION_GLYPHS[glyph]
    )
    .replace(
      /(?<![\d/])(?:(\d+)[ -])?(1\/2|1\/4|3\/4)(?![\d/])/g,
      (_m, whole: string | undefined, fraction: string) =>
        whole ? `${whole} and ${FRACTIONS[fraction][0]}` : FRACTIONS[fraction][1]
    )
    .replace(/\b(\d)['’′]\s?(\d{1,2})["”″]/g, '$1 foot $2')
    .replace(/(\d)\s?°\s?C\b/g, '$1 degrees Celsius')
    .replace(/(\d)\s?°\s?F\b/g, '$1 degrees Fahrenheit')
    .replace(/(\d)\s?–\s?(?=\d)/g, '$1 to ');
}

const AUXILIARY =
  "(?:did|do|does|can|could|will|would|shall|should|may|might|must|let|make|made|to|didn['’]t|don['’]t|" +
  "doesn['’]t|can['’]t|couldn['’]t|won['’]t|wouldn['’]t|shouldn['’]t|help|helped|hear|heard|watch|watched|see|saw)";
/** Third person singular "read" is always past tense; the present is "reads". */
const PAST_READ = new RegExp(
  `(?<!\\b${AUXILIARY}\\s)\\b((?:he|she|it|who)\\s+(?:\\p{L}+ly\\s+)?)read\\b`,
  'giu'
);
const LEAD_METAL =
  /\b([Ll])ead(?=\s+(?:pipes?|pipework|pencils?|weights?|bullets?|shot|paint|poisoning|coffins?|roof|roofing|soldiers?|mines?|balls?|ore|sheeting|plates?)\b)/g;
const CLOSE_VERB =
  /(?<!\b(?:[Ss]o|[Tt]oo|[Vv]ery|[Aa]s|[Hh]ow|[Ii]s|[Ww]as|[Ww]ere|[Aa]re|[Bb]een|[Cc]ame|[Cc]ome|[Dd]rew|[Ss]tood|[Ss]at|[Gg]ot|[Kk]ept|[Ss]tay)\s)\b([Cc])lose(?=\s+(?:the|your|his|my|our|their|its|it|them|that|those|these)\b)/g;

function resolveHeteronyms(text: string): string {
  return text
    .replace(PAST_READ, '$1red')
    .replace(LEAD_METAL, (_m, first: string) => (first === 'L' ? 'Led' : 'led'))
    .replace(CLOSE_VERB, (_m, first: string) => (first === 'C' ? 'Cloze' : 'cloze'));
}

/** In capitals, "IT WAS US" is otherwise spelled out as "I.T. was U.S.". */
function calmCapitals(text: string): string {
  const letters = text.replace(/[^\p{L}]/gu, '');
  if (letters.length < 6 || letters !== letters.toUpperCase() || !/\s/.test(text.trim())) {
    return text;
  }
  return text.replace(/\b(IT|US)\b/g, (word) => word.toLowerCase());
}

export function normalizeForSpeech(text: string): string {
  return resolveHeteronyms(
    expandMeasures(expandAbbreviations(expandRomanNumerals(calmCapitals(text))))
  );
}

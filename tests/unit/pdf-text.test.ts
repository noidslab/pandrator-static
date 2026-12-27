import { describe, expect, it } from 'vitest';
import {
  CHAPTER_MARKER,
  PAGE_MARKER,
  assemblePdfPage,
  assemblePdfText,
  buildMarkedText,
  countMarkers,
  isLikelyScanned,
  isPredominantlyRotated,
  joinBrokenWords,
  rotatedShare,
  stripRunningEdgeLines,
  type PdfTextItem
} from '../../src/lib/text/pdf-text';

function item(str: string, x: number, y: number, fontSize: number, width: number): PdfTextItem {
  return { str, x, y, fontSize, width };
}

describe('pdf-text assembly (M11.1)', () => {
  it('joins same-line fragments and separates lines with single newlines', () => {
    const page = assemblePdfPage([
      item('Hello', 72, 700, 11, 30),
      item('world', 110, 700, 11, 28),
      item('Second line.', 72, 686, 11, 60)
    ]);
    expect(page).toBe('Hello world\nSecond line.');
  });

  it('keeps a visual word gap between adjacent fragments', () => {
    const page = assemblePdfPage([item('Word', 72, 700, 11, 24), item('two', 104, 700, 11, 20)]);
    expect(page).toBe('Word two');
  });

  it('inserts a blank line before and after a larger heading line', () => {
    const page = assemblePdfPage([
      item('Chapter One', 72, 720, 16, 70),
      item('Body line one.', 72, 700, 11, 70),
      item('Body line two.', 72, 686, 11, 70)
    ]);
    expect(page).toBe('Chapter One\n\nBody line one.\nBody line two.');
  });

  it('separates pages with a blank line and drops empty pages', () => {
    const text = assemblePdfText([
      [item('Page one.', 72, 700, 11, 50)],
      [],
      [item('Page three.', 72, 700, 11, 55)]
    ]);
    expect(text).toBe('Page one.\n\nPage three.');
  });

  it('handles an empty page without throwing', () => {
    expect(assemblePdfPage([])).toBe('');
  });
});

describe('scanned detection (M11.1)', () => {
  it('treats a 1–2 page PDF with under 50 characters as scanned', () => {
    expect(isLikelyScanned(0, 1)).toBe(true);
    expect(isLikelyScanned(49, 2)).toBe(true);
    expect(isLikelyScanned(50, 1)).toBe(false);
    expect(isLikelyScanned(400, 2)).toBe(false);
  });

  it('scales the threshold with page count for multi-page scans', () => {
    expect(isLikelyScanned(100, 10)).toBe(true); // < 30 chars/page
    expect(isLikelyScanned(400, 10)).toBe(false);
  });
});

describe('chapter markers (M11.1)', () => {
  it('replaces a duplicate outline heading line with the marker line', () => {
    const text = buildMarkedText(['Chapter One\nBody text.'], new Map([[0, 'Chapter One']]));
    expect(text).toBe(`${PAGE_MARKER}1\n\n${CHAPTER_MARKER}Chapter One\nBody text.\n`);
    expect(countMarkers(text)).toBe(1);
  });

  it('prepends a marker when the outline title is not the first line', () => {
    const text = buildMarkedText(['Body starts here.'], new Map([[0, 'Chapter Two']]));
    expect(text.startsWith(`${PAGE_MARKER}1\n\n${CHAPTER_MARKER}Chapter Two\n\n`)).toBe(true);
  });

  it('carries an outline title over empty pages to the next non-empty page', () => {
    const text = buildMarkedText(['', 'Chapter Three\nText.'], new Map([[0, 'Chapter Three']]));
    // Page 1 was empty, so the marker keeps the real 1-based page number.
    expect(text).toBe(`${PAGE_MARKER}2\n\n${CHAPTER_MARKER}Chapter Three\nText.\n`);
  });

  it('falls back to heading-line detection when there is no outline', () => {
    const text = buildMarkedText(
      [
        'Chapter 7\nSome prose continues.\nPart two of the story continues with a much longer sentence that clearly exceeds the eighty character heading limit.'
      ],
      new Map()
    );
    expect(text).toContain(`${CHAPTER_MARKER}Chapter 7\n`);
    expect(countMarkers(text)).toBe(1); // over-long "Part two…" line stays prose
  });

  it('does not mark headings when an outline already exists', () => {
    const text = buildMarkedText(['Chapter 9\nProse.'], new Map([[0, 'Chapter Nine']]));
    expect(text.startsWith(`${PAGE_MARKER}1\n\n${CHAPTER_MARKER}Chapter Nine\n\nChapter 9\n`)).toBe(
      true
    );
    expect(countMarkers(text)).toBe(1);
  });
});

describe('page markers (M11.4)', () => {
  it('prefixes every non-empty page with its 1-based page marker', () => {
    const text = buildMarkedText(['Page one body.', 'Page two body.'], new Map());
    expect(text.startsWith(`${PAGE_MARKER}1\n\nPage one body.`)).toBe(true);
    expect(text).toContain(`\n\n${PAGE_MARKER}2\n\nPage two body.`);
    // Chapter counting is unaffected by page markers.
    expect(countMarkers(text)).toBe(0);
  });

  it('leaves empty pages unmarked but keeps true page numbering', () => {
    const text = buildMarkedText(['', 'Second page only.'], new Map());
    expect(text.startsWith(`${PAGE_MARKER}2\n\n`)).toBe(true);
    expect(text).not.toContain(`${PAGE_MARKER}1`);
  });
});

describe('two-column reading order (M11.5)', () => {
  it('reads the whole left column before the right column', () => {
    const lefts = [
      'Left one line of text here now.',
      'Left two line of text here now.',
      'Left three line of text here.'
    ];
    const rights = [
      'Right one text measure begins.',
      'Right two text measure begins.',
      'Right three text measure.'
    ];
    const items: PdfTextItem[] = [];
    lefts.forEach((str, i) => items.push(item(str, 72, 700 - i * 17, 11, str.length * 5)));
    rights.forEach((str, i) => items.push(item(str, 340, 700 - i * 17, 11, str.length * 5)));

    const page = assemblePdfPage(items);
    const lines = page.split('\n');
    expect(lines).toHaveLength(6);
    expect(lines.slice(0, 3).map((line) => line.split(' ')[1])).toEqual(['one', 'two', 'three']);
    expect(lines.slice(3).map((line) => line.split(' ')[1])).toEqual(['one', 'two', 'three']);
    expect(lines[0].startsWith('Left')).toBe(true);
    expect(lines[3].startsWith('Right')).toBe(true);
  });

  it('keeps a single measure with an occasional wide gap as one column', () => {
    const items: PdfTextItem[] = [
      item('Ordinary body line one of the single measure here.', 72, 700, 11, 260),
      item('Ordinary', 72, 683, 11, 50),
      item('header', 400, 683, 11, 40), // one wide gap on one line only
      item('Ordinary body line three of the single measure here.', 72, 666, 11, 260)
    ];
    const page = assemblePdfPage(items);
    // evidence below the 40%-of-lines bar → no split, gap renders as a word space
    expect(page.split('\n')).toHaveLength(3);
    expect(page).toContain('Ordinary header');
  });
});

describe('running edge lines (M11.5)', () => {
  const edgePage = (n: number): PdfTextItem[] => [
    item('The Lantern Keeper', 100, 700, 9, 90),
    item(`Keeper line ${n} a of the story continues.`, 72, 680, 11, 200),
    item(`Keeper line ${n} b keeps the flowing paragraph alive.`, 72, 663, 11, 240),
    item(`- ${n} -`, 300, 640, 9, 20)
  ];

  it('strips a repeated header and page numbers but keeps every body line', () => {
    const pages = [1, 2, 3, 4, 5].map(edgePage);
    const cleaned = stripRunningEdgeLines(pages);
    const strings = cleaned.flat().map((entry) => entry.str);
    expect(strings).not.toContain('The Lantern Keeper');
    expect(strings.filter((str) => str.startsWith('- '))).toHaveLength(0);
    expect(strings.filter((str) => str.startsWith('Keeper line'))).toHaveLength(10);
  });

  it('needs at least three pages and keeps one-off edge lines', () => {
    const twoPages = [stripRunningEdgeLines([edgePage(1), edgePage(2)])];
    expect(twoPages[0][0]).toHaveLength(edgePage(1).length); // below the page floor
    const varied = [1, 2, 3, 4, 5].map((n) => [
      item(`Unique Header ${n}`, 100, 700, 9, 90),
      item(`Body ${n} continues with its own words.`, 72, 660, 11, 200)
    ]);
    const kept = stripRunningEdgeLines(varied)
      .flat()
      .map((entry) => entry.str);
    expect(kept.filter((str) => str.startsWith('Unique Header'))).toHaveLength(5);
  });
});

describe('rotation detection (M11.5)', () => {
  it('flags predominantly rotated books and quantifies the share', () => {
    const rotated: PdfTextItem = { ...item('Sideways text', 72, 700, 11, 80), rotation: 90 };
    expect(isPredominantlyRotated([[rotated, rotated], [rotated]])).toBe(true);
    expect(rotatedShare([[rotated]])).toBe(1);
    const uprightTexts = [
      'Up one continues with several ordinary words',
      'Up two continues with several ordinary words'
    ];
    const rotatedText = 'Sideways text';
    const upright = uprightTexts.map((str, i) => item(str, 72, 700 - i * 17, 11, str.length * 5));
    const mixed = [[...upright, { ...item(rotatedText, 72, 666, 11, 80), rotation: 90 }]];
    expect(isPredominantlyRotated(mixed)).toBe(false);
    expect(rotatedShare(mixed)).toBeCloseTo(
      rotatedText.length / (uprightTexts[0].length + uprightTexts[1].length + rotatedText.length),
      5
    );
    expect(isPredominantlyRotated([upright])).toBe(false);
  });

  it('drops minority rotated fragments (watermarks) during assembly', () => {
    const page = assemblePdfPage([
      item('Real body line one.', 72, 700, 11, 110),
      item('Real body line two.', 72, 683, 11, 110),
      { ...item('CONFIDENTIAL', 200, 660, 14, 90), rotation: 90 }
    ]);
    expect(page).toBe('Real body line one.\nReal body line two.');
  });
});

describe('words and sentences broken by layout', () => {
  it('rejoins a word split at a line end', () => {
    expect(joinBrokenWords('It was an extraor-\ndinary, bright day')).toBe(
      'It was an extraordinary,\nbright day'
    );
    expect(joinBrokenWords('the news\u00AD\npaper came')).toBe('the newspaper\ncame');
  });

  it('keeps a real hyphen when the book spells the word that way elsewhere', () => {
    expect(joinBrokenWords('A well-known man. He was well-\nknown here.')).toBe(
      'A well-known man. He was well-known\nhere.'
    );
  });

  it('leaves dashes and capitalized compounds alone', () => {
    const text = 'he paused -\nthen spoke. The Anglo-\nSaxon king';
    expect(joinBrokenWords(text)).toBe(text);
  });

  it('carries a sentence and a broken word across the page turn', () => {
    const text = buildMarkedText(
      ['He watched the grey line of the extraor-', 'dinary horizon. Then he left.\nEnd.'],
      new Map()
    );
    expect(text).toBe(
      `${PAGE_MARKER}1\n\nHe watched the grey line of the extraordinary\nhorizon.\n${PAGE_MARKER}2 Then he left.\nEnd.\n`
    );
  });

  it('marks the page after the paragraph when the running sentence ends it', () => {
    const text = buildMarkedText(['It ran on over', 'the page.\n\nA new paragraph.'], new Map());
    expect(text).toBe(
      `${PAGE_MARKER}1\n\nIt ran on over\nthe page.\n\n${PAGE_MARKER}2\n\nA new paragraph.\n`
    );
  });

  it('does not join finished pages, headings or new chapters', () => {
    const separate = (first: string, second: string, outline = new Map<number, string>()) =>
      buildMarkedText([first, second], outline).includes(`\n\n${PAGE_MARKER}2\n\n`);
    expect(separate('It ended here.', 'the next page')).toBe(true);
    expect(separate('A Short Title', 'Body text starts')).toBe(true);
    expect(separate('it was cut', 'lower case', new Map([[1, 'Chapter Two']]))).toBe(true);
  });
});

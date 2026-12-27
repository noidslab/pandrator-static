import { describe, expect, it } from 'vitest';
import {
  consumePageMarkers,
  hasPageMarkers,
  type SourceSegment
} from '../../src/lib/text/page-provenance';

function seg(
  text: string,
  boundaryAfter: 'none' | 'paragraph' | 'chapter' = 'none'
): SourceSegment {
  return { text, boundaryAfter };
}

describe('consumePageMarkers (M11.4)', () => {
  it('passes text through untouched when there are no markers', () => {
    const out = consumePageMarkers([seg('Plain text.', 'paragraph'), seg('More.')]);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({
      text: 'Plain text.',
      boundaryAfter: 'paragraph',
      sourcePage: undefined
    });
    expect(out[1].text).toBe('More.');
    expect(hasPageMarkers('Plain text.')).toBe(false);
  });

  it('drops marker-only segments and records the page for following text', () => {
    const out = consumePageMarkers([
      seg('[[' + 'Page]]1.', 'paragraph'),
      seg('Body of page one.', 'paragraph'),
      seg('[[Page]]2.'),
      seg('Body of page two.', 'chapter')
    ]);
    expect(out.map((entry) => entry.text)).toEqual(['Body of page one.', 'Body of page two.']);
    expect(out[0].sourcePage).toBe(1);
    expect(out[1].sourcePage).toBe(2);
    expect(out[1].boundaryAfter).toBe('chapter');
  });

  it('promotes a dropped marker segment’s boundary onto the previous output', () => {
    const out = consumePageMarkers([
      seg('Ends a paragraph.', 'none'),
      seg('[[Page]]2.', 'paragraph'),
      seg('Next page body.')
    ]);
    expect(out).toHaveLength(2);
    // The paragraph pause lived on the marker segment; it must survive.
    expect(out[0].boundaryAfter).toBe('paragraph');
    expect(out[0].sourcePage).toBeUndefined();
    expect(out[1].sourcePage).toBe(2);
  });

  it('splits a segment when a marker is embedded mid-text', () => {
    const out = consumePageMarkers([
      seg('Tail of page one continues [[Page]]2. into page two without a break.', 'chapter')
    ]);
    expect(out).toHaveLength(2);
    expect(out[0].text).toBe('Tail of page one continues ');
    expect(out[0].sourcePage).toBeUndefined();
    expect(out[0].boundaryAfter).toBe('none');
    expect(out[1].text).toBe(' into page two without a break.');
    expect(out[1].sourcePage).toBe(2);
    expect(out[1].boundaryAfter).toBe('chapter');
  });

  it('handles consecutive markers (empty pages) and keeps the last page', () => {
    const out = consumePageMarkers([seg('[[Page]]4.[[Page]]5. Content here.')]);
    expect(out).toHaveLength(1);
    expect(out[0].text).toBe(' Content here.');
    expect(out[0].sourcePage).toBe(5);
  });

  it('keeps chapter membership via the shared source object', () => {
    const chapterTwo = {
      text: '[[Page]]7. First of chapter two.',
      boundaryAfter: 'none' as const,
      chapter: 1
    };
    const out = consumePageMarkers([
      { text: 'Old chapter tail.', boundaryAfter: 'chapter' as const, chapter: 0 },
      chapterTwo
    ]);
    expect(out).toHaveLength(2);
    expect(out[1].source).toBe(chapterTwo);
    expect(out[1].sourcePage).toBe(7);
  });
});

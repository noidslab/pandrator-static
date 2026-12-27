/**
 * M05.10 pronunciation semantics: literal matching, sequential rule order,
 * and literal (never interpreted) replacements.
 */
import { describe, expect, it } from 'vitest';
import { applyPronunciation, type PronunciationRule } from '../../src/lib/text/review';

function rule(find: string, replace: string, caseSensitive = false): PronunciationRule {
  return { find, replace, caseSensitive };
}

describe('applyPronunciation', () => {
  it('applies rules sequentially in list order', () => {
    const text = 'See the README for details.';
    const result = applyPronunciation(text, [
      rule('README', 'read-me', true),
      rule('read-me', 'R', true)
    ]);
    expect(result).toBe('See the R for details.');
  });

  it('is case-insensitive by default and case-sensitive on request', () => {
    const rules = [rule('readme', 'guide')];
    expect(applyPronunciation('README readme ReadMe', rules)).toBe('guide guide guide');
    expect(applyPronunciation('README readme ReadMe', [rule('readme', 'guide', true)])).toBe(
      'README guide ReadMe'
    );
  });

  it('treats regular-expression metacharacters in the find text literally', () => {
    expect(applyPronunciation('a.b aXb', [rule('.', '?')])).toBe('a?b aXb');
    expect(applyPronunciation('a.c and abc', [rule('a.c', 'X')])).toBe('X and abc');
    expect(applyPronunciation('cost (usd) 5', [rule('(usd)', 'dollars')])).toBe('cost dollars 5');
  });

  it('keeps replacement text literal, including dollar patterns', () => {
    expect(applyPronunciation('hello world', [rule('world', '$&!')])).toBe('hello $&!');
    expect(applyPronunciation('hello world', [rule('world', 'price $1')])).toBe('hello price $1');
  });

  it('skips empty find patterns safely', () => {
    expect(applyPronunciation('untouched', [rule('', 'anything')])).toBe('untouched');
  });

  it('replaces every occurrence of a repeated pattern', () => {
    expect(applyPronunciation('US and US and us', [rule('us', 'America', false)])).toBe(
      'America and America and America'
    );
    expect(applyPronunciation('US and US and us', [rule('US', 'America', true)])).toBe(
      'America and America and us'
    );
  });
});

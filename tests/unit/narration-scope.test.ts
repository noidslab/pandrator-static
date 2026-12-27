import { expect, it } from 'vitest';
import { defaultSkipReason } from '../../src/lib/text/narration-scope';

it('skips unmistakable reference headings, preserving narrative and ambiguous titles', () => {
  for (const title of [
    'Copyright',
    'TABLE OF CONTENTS',
    'Index',
    'Bibliography',
    'References',
    'Publishing information',
    'About the author'
  ]) {
    expect(defaultSkipReason(title), title).not.toBeNull();
  }
  for (const title of [
    'Introduction',
    'Foreword',
    'Prologue',
    'Chapter 1',
    'The Index',
    'A story about the author'
  ]) {
    expect(defaultSkipReason(title), title).toBeNull();
  }
});

import { describe, expect, it } from 'vitest';
import { renderSrt } from '../../src/lib/text/subtitles';
import type { ExportPlan } from '../../src/lib/audio/timeline';

function plan(): ExportPlan {
  return {
    sampleRate: 24000,
    takes: [
      {
        segmentId: 'seg-0',
        ordinal: 0,
        chapterId: 'ch-1',
        takeId: 'take-0',
        opfsPath: 'p/take-0.wav',
        takeSampleRate: 24000,
        takeFrames: 48000,
        pauseFrames: 7200
      },
      {
        segmentId: 'seg-1',
        ordinal: 1,
        chapterId: 'ch-1',
        takeId: 'take-1',
        opfsPath: 'p/take-1.wav',
        takeSampleRate: 24000,
        takeFrames: 24000,
        pauseFrames: 24000
      }
    ],
    chapters: [],
    takeFrames: 72000,
    pauseFrames: 31200,
    totalFrames: 103200
  };
}

describe('SRT subtitle rendering (M12)', () => {
  it('times one cue per take from integer frame offsets, pauses excluded', () => {
    const rendered = renderSrt(
      plan(),
      new Map([
        ['seg-0', 'First spoken line.'],
        ['seg-1', 'Second line.']
      ])
    );
    expect(rendered.cueCount).toBe(2);
    expect(rendered.text).toBe(
      '1\n00:00:00,000 --> 00:00:02,000\nFirst spoken line.\n\n' +
        '2\n00:00:02,300 --> 00:00:03,300\nSecond line.\n'
    );
  });

  it('skips takes with empty speech text without renumbering gaps', () => {
    const rendered = renderSrt(plan(), new Map([['seg-0', 'Only line.']]));
    expect(rendered.cueCount).toBe(1);
    expect(rendered.text).toBe('1\n00:00:00,000 --> 00:00:02,000\nOnly line.\n');
  });

  it('renders an empty plan as zero cues with empty text', () => {
    const empty: ExportPlan = {
      sampleRate: 24000,
      takes: [],
      chapters: [],
      takeFrames: 0,
      pauseFrames: 0,
      totalFrames: 0
    };
    const rendered = renderSrt(empty, new Map());
    expect(rendered.cueCount).toBe(0);
    expect(rendered.text).toBe('');
  });
});

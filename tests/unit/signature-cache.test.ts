import { expect, it, vi } from 'vitest';
import { createSignatureResolver, segmentSignature } from '../../src/lib/jobs/manifest';
import type { SegmentRecord, SegmentSettings } from '../../src/lib/storage/types';

it('reuses unchanged signatures and invalidates each speech-affecting segment field', () => {
  const calculate = vi.fn(segmentSignature);
  const settings: SegmentSettings = { voice: 'af_heart', speed: 1, quality: 'auto' };
  const model = { modelId: 'kokoro', modelRevision: 'pinned' };
  const resolve = createSignatureResolver(settings, model, calculate);
  const segment: SegmentRecord = {
    id: 'one',
    projectId: 'p',
    revisionId: 'r',
    chapterId: 'c',
    ordinal: 0,
    sourceText: 'Hello.',
    speechText: 'Hello.',
    textRevision: 1,
    pronunciationRevision: 0,
    boundaryAfter: 'none'
  };
  const first = resolve(segment);
  for (let i = 0; i < 50; i++) expect(resolve({ ...segment })).toBe(first);
  expect(calculate).toHaveBeenCalledTimes(1);
  for (const change of [
    { speechText: 'Goodbye.' },
    { textRevision: 2 },
    { pronunciationRevision: 1 },
    { voiceOverride: 'af_bella' }
  ]) {
    Object.assign(segment, change);
    expect(resolve(segment)).toBe(
      segmentSignature(
        segment,
        { ...settings, voice: segment.voiceOverride ?? settings.voice },
        model
      )
    );
  }
  expect(calculate).toHaveBeenCalledTimes(5);
  // Cache lifetime is one run: different speed/model gets a fresh signature.
  expect(createSignatureResolver({ ...settings, speed: 1.5 }, model)(segment)).not.toBe(
    resolve(segment)
  );
});

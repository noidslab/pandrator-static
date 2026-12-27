import { describe, expect, it } from 'vitest';
import { effectiveSettings, segmentSignature } from '../../src/lib/jobs/manifest';
import { speechInput } from '../../src/lib/tts/settings';
import { canonicalJson } from '../../src/lib/storage/project-backup';
import { sha256Hex } from '../../src/lib/util/sha256';
import type { SegmentSettings } from '../../src/lib/storage/types';

describe('shared speech settings', () => {
  it('maps reviewed text and effective settings without modifying either', () => {
    const settings: SegmentSettings = { voice: 'af_heart', speed: 1.5, quality: 'webgpu-fp32' };
    const segment = { voiceOverride: 'af_bella', speechText: 'Hello my friend.' };
    const request = speechInput({
      projectId: 'p',
      runToken: 'r',
      text: segment.speechText,
      settings: effectiveSettings(segment, settings)
    });
    expect(request).toEqual({
      projectId: 'p',
      runToken: 'r',
      text: 'Hello my friend.',
      voice: 'af_bella',
      speed: 1.5,
      preferDevice: 'webgpu'
    });
    expect(settings.voice).toBe('af_heart');
  });

  it('invalidates old unapplied-speed takes but preserves existing normal-speed signatures', () => {
    const segment = { speechText: 'Hello.', textRevision: 1, pronunciationRevision: 1 };
    const model = { modelId: 'kokoro', modelRevision: 'pinned' };
    for (const speed of [1, 1.5]) {
      const settings: SegmentSettings = { voice: 'af_heart', speed, quality: 'auto' };
      const legacy = sha256Hex(
        new TextEncoder().encode(canonicalJson({ ...segment, ...settings, ...model }))
      );
      const current = segmentSignature(segment, settings, model);
      if (speed === 1) expect(current).toBe(legacy);
      else expect(current).not.toBe(legacy);
    }
  });
});

import type { SegmentSettings } from '../storage/types';
import type { SynthesizeInput } from './tts';
import { normalizeForSpeech } from './normalize';

export const DEFAULT_SPEECH_SETTINGS: SegmentSettings = {
  voice: 'af_heart',
  speed: 1,
  quality: 'auto'
};

/** Preview and durable generation must project settings onto the same worker request. */
export function speechInput(input: {
  projectId: string;
  runToken: string;
  text: string;
  settings: SegmentSettings;
}): SynthesizeInput {
  return {
    projectId: input.projectId,
    runToken: input.runToken,
    text: normalizeForSpeech(input.text),
    voice: input.settings.voice,
    speed: input.settings.speed,
    preferDevice: input.settings.quality === 'wasm-q8' ? 'wasm' : 'webgpu'
  };
}

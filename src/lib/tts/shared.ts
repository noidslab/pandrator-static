import type { SegmentSettings } from '../storage/types';
import { TtsEngine } from './tts';

/** One lazy model session for previews and durable generation within this tab. */
export const sharedTts = new TtsEngine();

/** Load the model of the chosen voice now, so that pressing Play is not a wait. */
export function warmUpVoice(settings: SegmentSettings): void {
  sharedTts.warmUp({
    voice: settings.voice,
    preferDevice: settings.quality === 'wasm-q8' ? 'wasm' : 'webgpu'
  });
}

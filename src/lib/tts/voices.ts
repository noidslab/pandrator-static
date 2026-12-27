/** Voices offered in the app. The voice alone decides which engine speaks. */

export type SpeechEngine = 'kokoro' | 'supertonic' | 'phonon';

export interface PresetVoice {
  id: string;
  label: string;
}

/** Kokoro voices staged by scripts/stage-tts-assets.mjs. */
export const PRESET_VOICES: PresetVoice[] = [
  { id: 'af_heart', label: 'Heart (English, female)' },
  { id: 'af_bella', label: 'Bella (English, female)' },
  { id: 'af_nicole', label: 'Nicole (English, female)' },
  { id: 'af_jessica', label: 'Jessica (English, female)' },
  { id: 'af_kore', label: 'Kore (English, female)' },
  { id: 'af_sarah', label: 'Sarah (English, female)' },
  { id: 'af_nova', label: 'Nova (English, female)' },
  { id: 'af_alloy', label: 'Alloy (English, female)' },
  { id: 'am_michael', label: 'Michael (English, male)' },
  { id: 'am_fenrir', label: 'Fenrir (English, male)' },
  { id: 'am_adam', label: 'Adam (English, male)' },
  { id: 'bf_emma', label: 'Emma (British, female)' },
  { id: 'bf_isabella', label: 'Isabella (British, female)' },
  { id: 'bf_alice', label: 'Alice (British, female)' },
  { id: 'bm_daniel', label: 'Daniel (British, male)' },
  { id: 'bm_fable', label: 'Fable (British, male)' }
];

/** Supertonic voices staged by scripts/stage-supertonic-assets.mjs. */
export const SUPERTONIC_VOICES: PresetVoice[] = (['f', 'm'] as const).flatMap((kind) =>
  [1, 2, 3, 4, 5].map((n) => ({
    id: `st_${kind}${n}`,
    label: `${kind === 'f' ? 'Female' : 'Male'} ${n} (English)`
  }))
);

/** Phonon voices staged by scripts/stage-phonon-assets.mjs: the calmer ones of its catalogue. */
export const PHONON_VOICES: PresetVoice[] = [
  { id: 'ph_delia', label: 'Delia (English, female)' },
  { id: 'ph_everly', label: 'Everly (English, female)' },
  { id: 'ph_hadley', label: 'Hadley (English, female)' },
  { id: 'ph_harper', label: 'Harper (English, female)' },
  { id: 'ph_miles', label: 'Miles (English, male)' },
  { id: 'ph_preston', label: 'Preston (English, male)' },
  { id: 'ph_sterling', label: 'Sterling (English, male)' },
  { id: 'ph_bryony', label: 'Bryony (British, female)' },
  { id: 'ph_imogen', label: 'Imogen (British, female)' },
  { id: 'ph_edwin', label: 'Edwin (British, male)' },
  { id: 'ph_hugh', label: 'Hugh (British, male)' },
  { id: 'ph_spencer', label: 'Spencer (British, male)' }
];

/** Kokoro ids start with a language and gender pair, so these prefixes cannot collide. */
export function engineForVoice(voice: string): SpeechEngine {
  if (voice.startsWith('st_')) return 'supertonic';
  return voice.startsWith('ph_') ? 'phonon' : 'kokoro';
}

/**
 * Whether several copies of the model can share the GPU to good effect. Supertonic
 * speaks several passages in one pass instead. One Phonon model keeps the GPU busy
 * about 90% of the time; more copies made it 8% faster at best and take seconds to load.
 */
export function gainsFromWorkers(voice: string): boolean {
  return engineForVoice(voice) === 'kokoro';
}

/** How slow and fast a voice can speak. */
export function speedRange(voice: string): { min: number; max: number } {
  return engineForVoice(voice) === 'phonon' ? { min: 0.8, max: 1.4 } : { min: 0.5, max: 2 };
}

/** The nearest speed the voice can speak at. */
export function speedFor(voice: string, speed: number): number {
  const { min, max } = speedRange(voice);
  return Math.max(min, Math.min(max, speed));
}

/** `st_f1` → `F1`, the upstream voice style name. */
export function supertonicStyle(voice: string): string {
  if (!/^st_[fm][1-9]$/.test(voice)) throw new Error(`Unknown voice: ${voice}`);
  return voice.slice(3).toUpperCase();
}

/** `ph_hugh` → `hugh`, the staged voice file. */
export function phononVoice(voice: string): string {
  if (!PHONON_VOICES.some(({ id }) => id === voice)) throw new Error(`Unknown voice: ${voice}`);
  return voice.slice(3);
}

export function voiceLabel(voice: string): string {
  return (
    [...PRESET_VOICES, ...SUPERTONIC_VOICES, ...PHONON_VOICES].find((entry) => entry.id === voice)
      ?.label ?? voice
  );
}

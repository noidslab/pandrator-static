import { narrationSegments } from '../text/narration-scope';
/**
 * Generation manifest + request signatures (M06.1).
 *
 * A run's manifest is the immutable ordered segment list captured at start;
 * the request signature pins everything that must invalidate a take when it
 * changes (segment text/pronunciation revisions + voice/speed/quality +
 * model identity). Backend device is deliberately NOT part of the signature:
 * wasm and webgpu produce the same intended audio for identical settings.
 */
import { chaptersForRevision, segmentsForRevision, getRecord } from '../storage/db';
import { canonicalJson } from '../storage/project-backup';
import type { SegmentRecord, SegmentSettings } from '../storage/types';
import { normalizeForSpeech } from '../tts/normalize';
import { engineForVoice } from '../tts/voices';
import { sha256Hex } from '../util/sha256';

/**
 * M12.1: the effective settings for one segment — its preset-voice
 * assignment (if any) layered over the run's settings. Every signature,
 * skip-check, synthesis call, and take record must use this same value so
 * takes retain the exact voice settings they were generated with.
 */
export function effectiveSettings(
  segment: Pick<SegmentRecord, 'voiceOverride'>,
  settings: SegmentSettings
): SegmentSettings {
  return segment.voiceOverride ? { ...settings, voice: segment.voiceOverride } : settings;
}

/**
 * Pinned exactly by scripts/stage-tts-assets.mjs (package-lock + MANIFEST).
 * Used only when models/kokoro/MANIFEST.json cannot be read (tests/dev).
 */
const FALLBACK_MODEL = {
  modelId: 'onnx-community/Kokoro-82M-v1.0-ONNX',
  modelRevision: '1939ad2a8e416c0acfeecc08a694d14ef25f2231'
};

/** Pinned exactly by scripts/supertonic-assets.lock.json. */
const SUPERTONIC_MODEL = {
  modelId: 'Supertone/supertonic-3',
  modelRevision: '3cadd1ee6394adea1bd021217a0e650ede09a323'
};

/** Pinned exactly by scripts/phonon-assets.lock.json. */
const PHONON_MODEL = {
  modelId: 'gradium/phonon-31m-en',
  modelRevision: '92741c5b07d085ff840e26fea8ce43110b87852f'
};

export interface ModelIdentity {
  modelId: string;
  modelRevision: string;
}

/** The voice decides the engine, so it also decides which model a take came from. */
export function modelForVoice(voice: string, kokoro: ModelIdentity): ModelIdentity {
  return { kokoro, supertonic: SUPERTONIC_MODEL, phonon: PHONON_MODEL }[engineForVoice(voice)];
}

/** Runtime and weight precision recorded on each take as facts. */
export function runtimeForVoice(
  voice: string,
  backend: 'webgpu' | 'wasm'
): { runtimeVersion: string; precision: string } {
  switch (engineForVoice(voice)) {
    case 'supertonic':
      return { runtimeVersion: 'supertonic-3+onnxruntime-web@1.30.0', precision: 'fp32' };
    case 'phonon':
      return { runtimeVersion: 'phonon-tts@0.10.2', precision: 'q8' };
    case 'kokoro':
      return {
        runtimeVersion: 'kokoro-js@1.2.1+onnxruntime-web@1.30.0',
        precision: backend === 'webgpu' ? 'fp32' : 'q8'
      };
  }
}

let modelIdentity: Promise<ModelIdentity> | null = null;

/** Same-origin static manifest; cached for the whole session. */
export function getModelIdentity(baseUrl = ''): Promise<ModelIdentity> {
  modelIdentity ??= fetch(`${baseUrl}models/kokoro/MANIFEST.json`)
    .then(async (response) => {
      if (!response.ok) throw new Error(`manifest ${response.status}`);
      const manifest = (await response.json()) as { modelRepo?: string; revision?: string };
      if (!manifest.modelRepo || !manifest.revision) throw new Error('manifest fields missing');
      return { modelId: manifest.modelRepo, modelRevision: manifest.revision };
    })
    .catch(() => FALLBACK_MODEL);
  return modelIdentity;
}

/** Test/parallel-project seam — clears the session cache. */
export function resetModelIdentityCache(): void {
  modelIdentity = null;
}

export function segmentSignature(
  segment: Pick<SegmentRecord, 'speechText' | 'textRevision' | 'pronunciationRevision'>,
  settings: SegmentSettings,
  kokoro: ModelIdentity
): string {
  const model = modelForVoice(settings.voice, kokoro);
  // Device/runtime deliberately excluded: wasm and webgpu must agree on the
  // same intended audio, and an ort patch bump should not invalidate takes.
  // The applied runtime is recorded on each take as a fact instead.
  const spoken = normalizeForSpeech(segment.speechText);
  return sha256Hex(
    new TextEncoder().encode(
      canonicalJson({
        speechText: segment.speechText,
        // Only passages whose spoken form differs are regenerated when the
        // reading rules improve; every other saved take stays valid.
        ...(spoken !== segment.speechText ? { spoken } : {}),
        textRevision: segment.textRevision,
        pronunciationRevision: segment.pronunciationRevision,
        voice: settings.voice,
        speed: settings.speed,
        // Older takes recorded non-default speed without applying it to inference.
        ...(settings.speed !== 1 ? { speedApplied: true } : {}),
        quality: settings.quality,
        style: settings.style,
        modelId: model.modelId,
        modelRevision: model.modelRevision
      })
    )
  );
}

/** Cache only signature computation within one run, never completion/storage state. */
export function createSignatureResolver(
  settings: SegmentSettings,
  model: ModelIdentity,
  calculate = segmentSignature
): (segment: SegmentRecord) => string {
  const fixedSettings = {
    ...settings,
    ...(settings.style ? { style: { ...settings.style } } : {})
  };
  const fixedModel = { ...model };
  const cache = new Map<
    string,
    {
      text: string;
      revision: number;
      pronunciation: number;
      voice: string | undefined;
      signature: string;
    }
  >();
  return (segment) => {
    const previous = cache.get(segment.id);
    if (
      previous &&
      previous.text === segment.speechText &&
      previous.revision === segment.textRevision &&
      previous.pronunciation === segment.pronunciationRevision &&
      previous.voice === segment.voiceOverride
    ) {
      return previous.signature;
    }
    const signature = calculate(segment, effectiveSettings(segment, fixedSettings), fixedModel);
    cache.set(segment.id, {
      text: segment.speechText,
      revision: segment.textRevision,
      pronunciation: segment.pronunciationRevision,
      voice: segment.voiceOverride,
      signature
    });
    return signature;
  };
}

export interface GenerationManifest {
  projectId: string;
  revisionId: string;
  settings: SegmentSettings;
  segmentIds: string[];
  createdAt: number;
}

/** Ordered manifest of the project's active revision (M06.1). */
export async function buildManifest(
  projectId: string,
  settings: SegmentSettings
): Promise<GenerationManifest | null> {
  const project = await getRecord('projects', projectId);
  if (!project) return null;
  const segments = narrationSegments(
    await segmentsForRevision(projectId, project.activeRevisionId),
    await chaptersForRevision(projectId, project.activeRevisionId)
  );
  segments.sort((a, b) => a.ordinal - b.ordinal);
  return {
    projectId,
    revisionId: project.activeRevisionId,
    settings: { ...settings },
    segmentIds: segments.map((segment) => segment.id),
    createdAt: Date.now()
  };
}

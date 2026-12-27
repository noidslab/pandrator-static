/**
 * Persistent record contracts from static-pandrator.md section 5 (M04.1).
 *
 * Pure types only: importing this module must not touch IndexedDB or OPFS so
 * workers, UI, and tests can share the vocabulary safely.
 */

export const SCHEMA_VERSION = 1;

/** Bumped when the record layout changes; db.ts migrates across these. */
export const DB_VERSION = 1;

export type BoundaryAfter = 'none' | 'paragraph' | 'chapter';

export interface ProjectRecord {
  id: string;
  schemaVersion: number;
  title: string;
  /** Optional book metadata; older projects remain valid. Cover is a bounded raster data URL. */
  author?: string;
  coverDataUrl?: string;
  language: string;
  /** SHA-256 of the immutable source bytes. */
  sourceSha256: string;
  sourceId: string;
  /** The active text revision (chapter/segment set) being reviewed/generated. */
  activeRevisionId: string;
  createdAt: number;
  updatedAt: number;
}

/** Original import bytes: immutable, stored in OPFS, referenced from IDB. */
export interface SourceRecord {
  id: string;
  projectId: string;
  fileName: string;
  mediaType: string;
  byteSize: number;
  sha256: string;
  opfsPath: string;
  createdAt: number;
}

export interface ChapterRecord {
  /** Explicit user choice; absent uses conservative heading-based defaults. */
  narration?: 'include' | 'exclude';
  id: string;
  projectId: string;
  revisionId: string;
  ordinal: number;
  title: string;
}

export interface SegmentRecord {
  id: string;
  projectId: string;
  revisionId: string;
  chapterId: string;
  ordinal: number;
  /** Text exactly as extracted/cleaned from the source. */
  sourceText: string;
  /** Text that is actually sent to synthesis (after pronunciation rules). */
  speechText: string;
  /** Bumped when sourceText/speechText change; invalidates signatures. */
  textRevision: number;
  boundaryAfter: BoundaryAfter;
  /** Bumped when the pronunciation rule list changes. */
  pronunciationRevision: number;
  /** Set on split/merge provenance; older takes stay attributable. */
  derivedFrom?: string[];
  /** 1-based source page for PDF imports (M11.4 page-based review). */
  sourcePage?: number;
  /** M12.1 preset-voice assignment; absent means "use the run/global voice". */
  voiceOverride?: string;
}

/** Per-segment deterministic synthesis settings snapshot. */
export interface SegmentSettings {
  voice: string;
  speed: number;
  /** 'auto' lets the runtime pick webgpu/wasm; a fixed value enters the signature. */
  quality: 'auto' | 'webgpu-fp32' | 'wasm-q8';
  style?: Record<string, string | number | boolean>;
}

export interface TakeRecord {
  id: string;
  segmentId: string;
  projectId: string;
  /** Canonical desired-request signature (see jobs/signatures.ts). */
  requestSignature: string;
  // Actual execution facts — recorded separately from the desired signature.
  modelId: string;
  modelRevision: string;
  backend: 'webgpu' | 'wasm';
  precision: string;
  runtimeVersion: string;
  voice: string;
  speed: number;
  sampleRate: number;
  sampleCount: number;
  channels: number;
  fileSize: number;
  sha256: string;
  opfsPath: string;
  createdAt: number;
  /** 'writing' rows are uncommitted reservations reconciled at startup. */
  state: 'writing' | 'ready';
}

export interface TakeSelectionRecord {
  segmentId: string;
  projectId: string;
  takeId: string;
  selectedAt: number;
  /**
   * True once the user knowingly exported/kept a take whose signature no
   * longer matches the segment's current desired settings (M07.5).
   */
  mismatchAcknowledged?: boolean;
}

export type JobState =
  'queued' | 'running' | 'pausing' | 'paused' | 'interrupted' | 'completed' | 'failed' | 'canceled';

export interface JobProgress {
  total: number;
  completed: number;
  /** Sample counts of committed takes, for duration/ETA math (M06.9). */
  completedSamples: number;
  failed: number;
  currentSegmentId?: string;
}

export interface JobRecord {
  id: string;
  projectId: string;
  runToken: string;
  /** Immutable ordered manifest captured at start (M06.1). */
  manifestSegmentIds: string[];
  desiredSettings: SegmentSettings;
  state: JobState;
  progress: JobProgress;
  lastError?: string;
  createdAt: number;
  updatedAt: number;
}

export type ExportState = 'writing' | 'completed' | 'failed';

export interface ExportRecord {
  id: string;
  projectId: string;
  /** Hash of the immutable selected-take manifest captured at start (M08.1). */
  manifestHash: string;
  encoding: 'mp3' | 'wav';
  scope: 'book' | `chapter:${string}`;
  expectedDurationSamples: number;
  actualDurationSamples?: number;
  fileSize?: number;
  sha256?: string;
  opfsPath?: string;
  state: ExportState;
  error?: string;
  createdAt: number;
  completedAt?: number;
}

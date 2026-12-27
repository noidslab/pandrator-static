/** Shared message protocol between the main thread and text.worker.ts (M02.6). */
import type { BoundaryAfter } from '../storage/types';

export interface ExtractOptions {
  removeFootnotes: boolean;
  filterCitations: boolean;
  /**
   * 'text' runs the UTF-8 plain-text/paste extractor (M05.1); 'pdf' runs
   * pdf.js text-native extraction and then the same text path (M11.1);
   * default 'epub'.
   */
  kind?: 'epub' | 'text' | 'pdf';
}

export interface ExtractionProbe {
  narrativeDocumentCount: number;
  encryptedNarrativeResources: string[];
  rawVisibleTextChars: number;
  imageCount: number;
}

export interface TextExtractionProbe {
  chars: number;
  lines: number;
  file_name: string;
}

export interface ExtractionResult {
  ok: boolean;
  errorType: string | null;
  text: string;
  category: string;
  errorCode: string | null;
  message: string;
  probe: ExtractionProbe | TextExtractionProbe;
}

export interface SegmentOptions {
  language: string;
  maxSentenceLength?: number;
}

export interface SegmentBudget {
  mode: string;
  profile: string;
  target_chars: number;
  cap_chars: number;
  reason: string;
}

export interface SegmentedChapter {
  ordinal: number;
  title: string;
}

export interface SegmentedSegment {
  chapter: number;
  text: string;
  boundary_after: BoundaryAfter;
}

export interface SegmentResult {
  chapters: SegmentedChapter[];
  segments: SegmentedSegment[];
  budget: SegmentBudget;
  stats: { chars: number; segments: number; chapters: number };
}

export type BootStage = 'runtime' | 'package' | 'interpreter' | 'ready';

export type TextWorkerRequest =
  | {
      type: 'extract';
      requestId: string;
      projectId: string;
      runToken: string;
      fileName: string;
      buffer: ArrayBuffer;
      options: ExtractOptions;
    }
  | {
      type: 'segment';
      requestId: string;
      projectId: string;
      runToken: string;
      text: string;
      options: SegmentOptions;
    };

export type TextWorkerResponse =
  | {
      type: 'boot-status';
      requestId: string;
      stage: BootStage;
      detail?: string;
      loaded?: number;
      total?: number;
    }
  | {
      type: 'extract-result';
      requestId: string;
      projectId: string;
      runToken: string;
      result: ExtractionResult;
      ms: number;
    }
  | {
      type: 'segment-result';
      requestId: string;
      projectId: string;
      runToken: string;
      result: SegmentResult;
      ms: number;
    }
  | {
      type: 'extract-error' | 'segment-error';
      requestId: string;
      projectId: string;
      runToken: string;
      errorType: string;
      error: string;
    };

export interface ExtractProgress {
  stage: BootStage;
  detail?: string;
  loaded?: number;
  total?: number;
}

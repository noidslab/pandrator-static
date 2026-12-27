import type { ProjectRecord } from '../../storage/types';
import type { CreateProjectResult } from '../../text/review';

/** What an import found; shown until the page is reloaded. */
export interface ImportSummary {
  project: ProjectRecord;
  fileName: string;
  chars: number;
  chapters: number;
  segments: number;
  extractMs: number;
  segmentMs: number;
  budget: CreateProjectResult['budget'];
  /** The first few hundred characters. */
  preview: string;
}

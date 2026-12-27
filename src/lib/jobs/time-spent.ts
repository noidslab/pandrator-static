/** Where the time of a conversion went, as shares of the whole, for the page to show. */
import type { GenerationProgress } from './engine';

export interface TimeShare {
  id: 'gpu' | 'around' | 'waiting' | 'loading';
  label: string;
  /** 0 to 1; the shares of one run add up to 1. */
  share: number;
}

export function timeSpent({ throughput, elapsedMs }: GenerationProgress): TimeShare[] {
  if (!throughput || throughput.audioSeconds === 0 || elapsedMs <= 0) return [];
  const { synthesisMs, engineLoadMs, gpuMs, workers } = throughput;
  // With several workers this is about the average one.
  const total = Math.max(elapsedMs * workers, synthesisMs + engineLoadMs);
  // The GPU's clock and the page's are read at slightly different moments.
  const gpu = gpuMs === null ? synthesisMs : Math.min(gpuMs, synthesisMs);
  const parts: [TimeShare['id'], string, number][] = [
    ['gpu', gpuMs === null ? 'Speaking' : 'GPU calculating', gpu],
    ['around', 'Preparing text, collecting audio', synthesisMs - gpu],
    ['waiting', 'Waiting for the page', total - synthesisMs - engineLoadMs],
    ['loading', 'Loading the voice', engineLoadMs]
  ];
  return parts
    .map(([id, label, ms]) => ({ id, label, share: ms / total }))
    .filter(({ id, share }) => id === 'gpu' || share >= 0.005);
}

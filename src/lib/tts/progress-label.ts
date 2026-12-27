import { formatBytes } from '../assets/model-manifest';
import type { TtsProgress } from './protocol';

/** What the speech engine is doing, in words. */
export function describeTtsProgress(progress: TtsProgress): string {
  const size = progress.requiredBytes ? `, ~${formatBytes(progress.requiredBytes)}` : '';
  const counted = progress.loaded !== undefined && progress.total !== undefined;
  switch (progress.stage) {
    case 'starting':
      return 'Starting speech engine…';
    case 'verifying-assets':
      return counted
        ? `Verifying voice assets (${progress.loaded}/${progress.total}${size})…`
        : `Verifying voice assets${size ? ` (${size.slice(3)})` : '…'}`;
    case 'model-loading':
      return counted
        ? `Loading speech model (${Math.round((progress.loaded! / progress.total!) * 100)}%)…`
        : 'Loading speech model…';
    case 'synthesizing':
      return 'Synthesizing speech…';
    default:
      return 'Working…';
  }
}

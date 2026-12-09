// Messages between the page and the recognition worker. Files are posted as File objects: the
// worker reads them itself, in pieces, so audio never passes through the page's memory.
import type { TranscriptFile, TxSegment } from '@epub3-narration/core/book';

export type ToWorker =
  | { type: 'init'; base: string; model: string }
  | { type: 'transcribe'; track: number; file: File };

export type FromWorker =
  | { type: 'status'; message: string }
  | { type: 'ready' }
  | { type: 'progress'; track: number; processedMs: number }
  | { type: 'segment'; track: number; segment: TxSegment }
  | { type: 'done'; track: number; transcript: TranscriptFile }
  | { type: 'error'; message: string };

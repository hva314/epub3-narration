// epub3-narration core: the aligner (transcripts → sentence cues), the EPUB 3 Media Overlay
// builder (cues → wrapped XHTML, SMIL, package edits) and the streaming zip writer. Reading and
// upgrading a book live in './book' and the recognizer helpers in './asr' (their own entry
// points, so their names stay apart from the aligner's). No Node APIs: it runs in Node (with a
// DOM such as jsdom installed) and in browsers.
export * from './align/index.ts';
export * from './epub/index.ts';
export * from './limits.ts';
export * from './zip/index.ts';
export { systemClock, type Clock } from './clock.ts';

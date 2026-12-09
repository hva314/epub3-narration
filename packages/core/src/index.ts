// epub3-narration core: the aligner (transcripts → sentence cues) and the EPUB 3 Media Overlay
// builder (cues → wrapped XHTML, SMIL, package edits). No Node APIs: it runs in Node (with a DOM
// such as jsdom installed) and in browsers.
export * from './align/index.ts';
export * from './epub/index.ts';
export * from './limits.ts';
export * from './zip/index.ts';
export { systemClock, type Clock } from './clock.ts';

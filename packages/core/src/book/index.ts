// The book side of the pipeline, shared by the CLI and the browser: reading an EPUB from its
// bytes, upgrading it to EPUB 3, extracting and aligning sentences, cue files, transcripts and
// the live match check. No Node APIs; XML parsing uses the platform's DOMParser.
export * from './epub.ts';
export * from './upgrade.ts';
export * from './cues.ts';
export * from './transcripts.ts';
export * from './liveCheck.ts';
export * from './xml.ts';

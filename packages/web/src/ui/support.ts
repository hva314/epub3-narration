// What the page needs from the browser, checked before anything else: WebCodecs to decode the
// audio, the origin private file system to write the book (save.ts), and Web Locks to keep
// another tab from removing a book this one is still writing.

/** The features this browser lacks, in words; empty when it has them all. */
export function missingFeatures(): string[] {
  const missing: string[] = [];
  if (typeof AudioDecoder === 'undefined' || typeof EncodedAudioChunk === 'undefined') missing.push('WebCodecs audio decoding, to read the audio');
  if (typeof navigator.storage?.getDirectory !== 'function') missing.push('the origin private file system, to write the book');
  else if (typeof FileSystemFileHandle === 'undefined' || !('createWritable' in FileSystemFileHandle.prototype)) missing.push('writable files in the origin private file system, to write the book');
  if (!('locks' in navigator) || typeof navigator.locks?.request !== 'function') missing.push('Web Locks, to keep the book safe while it is written');
  if (typeof WebAssembly === 'undefined' || typeof Worker === 'undefined') missing.push('WebAssembly in a worker, to run the speech engine');
  return missing;
}

/** A phone or tablet: a touch screen and no mouse. The site is made for desktop browsers. */
export const touchOnly = (): boolean => matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches;

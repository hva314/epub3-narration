// The DOM the shared core expects at runtime: jsdom's DOMParser, installed as a global once,
// before any EPUB is read. Core writes XML itself, so no XMLSerializer is needed.
import { JSDOM } from 'jsdom';

/** Installs the DOM constructor the core calls at runtime, when the platform has none. */
export function installDomGlobals(): void {
  if (typeof globalThis.DOMParser === 'function') return;
  globalThis.DOMParser = new JSDOM('').window.DOMParser;
}

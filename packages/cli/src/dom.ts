// The DOM the shared core expects at runtime: jsdom's DOMParser and XMLSerializer, installed
// as globals once, before any EPUB is read.
import { JSDOM } from 'jsdom';

/** Installs the DOM constructors the core calls at runtime, when the platform has none. */
export function installDomGlobals(): void {
  if (typeof globalThis.DOMParser === 'function' && typeof globalThis.XMLSerializer === 'function') return;
  const window = new JSDOM('').window;
  globalThis.DOMParser = window.DOMParser;
  globalThis.XMLSerializer = window.XMLSerializer;
}

// Types for the jsdom parts the CLI uses (the package ships no declarations).
declare module 'jsdom' {
  export interface JsdomOptions {
    contentType?: string;
    url?: string;
    runScripts?: 'dangerously' | 'outside-only';
    resources?: unknown;
  }
  export class JSDOM {
    constructor(html?: string, options?: JsdomOptions);
    readonly window: Window & typeof globalThis;
  }
}

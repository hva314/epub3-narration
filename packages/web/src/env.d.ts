// Vite: modules imported with ?blob-worker are a worker's bundled source, as a string.
declare module '*?blob-worker' {
  const source: string;
  export default source;
}

interface ImportMetaEnv {
  readonly BASE_URL: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

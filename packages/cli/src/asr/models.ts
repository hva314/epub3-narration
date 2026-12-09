// The speech models the CLI uses: the pinned English, Vietnamese and Silero VAD files (pins in
// core), downloaded once into the user's cache and verified by size and SHA-256 before use. A --model-dir can
// point at files already on disk.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { CliError } from '../errors.ts';
import { MODELS, VAD, type ModelFile, type ModelSpec } from '@epub3-narration/core/asr';

/** The model id for a language, or the named model. */
export function modelFor(choice: string, language: 'en' | 'vi'): ModelSpec {
  if (choice === 'auto') return MODELS[language === 'vi' ? 'vi-gipformer-1.5' : 'en-zipformer-small']!;
  if (choice === 'en') return MODELS['en-zipformer-small']!;
  if (choice === 'vi') return MODELS['vi-gipformer-1.5']!;
  const spec = MODELS[choice];
  if (!spec) throw new CliError(`unknown model ${choice}; use auto, en, vi or one of: ${Object.keys(MODELS).join(', ')}`);
  return spec;
}

/** `$XDG_CACHE_HOME/epub3-narration/models`, or under ~/.cache. */
export function defaultModelsDir(): string {
  const xdg = process.env.XDG_CACHE_HOME?.trim();
  return join(xdg && xdg.length > 0 ? xdg : join(homedir(), '.cache'), 'epub3-narration', 'models');
}

export interface ModelPaths {
  spec: ModelSpec | null;
  encoder: string;
  decoder: string;
  joiner: string;
  tokens: string;
  vad: string;
}

async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

async function fileOk(path: string, bytes: number, sha256: string): Promise<boolean> {
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size !== bytes) return false;
    return (await sha256File(path)) === sha256;
  } catch {
    return false;
  }
}

export interface DownloadOptions {
  dir: string;
  download: boolean;
  fetchImpl?: typeof fetch;
  onStatus?: (message: string) => void;
}

/** Ensures one pinned file is present and correct; downloads it when allowed. */
export async function ensureFile(file: ModelFile, options: DownloadOptions): Promise<string> {
  const path = join(options.dir, file.dir, file.name);
  if (await fileOk(path, file.bytes, file.sha256)) return path;
  await rm(path, { force: true });
  if (!options.download) {
    throw new CliError(`the speech model file is missing: ${path}`, `download it from ${file.url} or allow the download`);
  }
  await mkdir(join(options.dir, file.dir), { recursive: true });
  options.onStatus?.(`downloading ${file.dir}/${file.name} (${(file.bytes / 1024 / 1024).toFixed(1)} MB)`);
  const impl = options.fetchImpl ?? fetch;
  let bytes: Uint8Array;
  try {
    const response = await impl(file.url, { redirect: 'follow' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    bytes = new Uint8Array(await response.arrayBuffer());
  } catch (error) {
    throw new CliError(`could not download ${file.url}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (bytes.length !== file.bytes) {
    throw new CliError(`downloaded ${file.url} has ${bytes.length} bytes, expected ${file.bytes}; not using it`);
  }
  const hash = createHash('sha256').update(bytes).digest('hex');
  if (hash !== file.sha256) throw new CliError(`downloaded ${file.url} has SHA-256 ${hash}, expected ${file.sha256}; not using it`);
  const part = `${path}.part`;
  await writeFile(part, bytes);
  await rename(part, path);
  return path;
}

/** Ensures the shared VAD file, in the cache or beside a local model. */
export async function ensureVad(options: DownloadOptions, localDir?: string): Promise<string> {
  if (localDir) {
    const beside = join(localDir, VAD.name);
    try {
      if ((await stat(beside)).isFile() && (await sha256File(beside)) === VAD.sha256) return beside;
    } catch {
      // fall through to the cache
    }
  }
  return ensureFile(VAD, options);
}

/** A model directory laid out with the expected file names; VAD is looked for beside it first. */
export async function localModel(dir: string): Promise<{ encoder: string; decoder: string; joiner: string; tokens: string }> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    throw new CliError(`no model directory at ${dir}`);
  }
  const has = (prefix: string, suffix = '') => names.find((name) => name.startsWith(prefix) && name.endsWith(suffix));
  const encoder = has('encoder', '.onnx');
  const decoder = has('decoder', '.onnx');
  const joiner = has('joiner', '.onnx');
  const tokens = has('tokens', '.txt');
  if (!encoder || !decoder || !joiner || !tokens) {
    throw new CliError(`${dir} is not a model directory: it needs encoder*.onnx, decoder*.onnx, joiner*.onnx and tokens.txt`);
  }
  return { encoder: join(dir, encoder), decoder: join(dir, decoder), joiner: join(dir, joiner), tokens: join(dir, tokens) };
}

export interface EnsureModelOptions {
  choice: string;
  language: 'en' | 'vi';
  modelDir?: string;
  modelsDir?: string;
  download: boolean;
  fetchImpl?: typeof fetch;
  onStatus?: (message: string) => void;
}

/** The complete set of files a transcription needs. */
export async function ensureModel(options: EnsureModelOptions): Promise<ModelPaths> {
  if (options.modelDir) {
    const files = await localModel(options.modelDir);
    const vad = await ensureVad({ dir: options.modelsDir ?? defaultModelsDir(), download: options.download, ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}), ...(options.onStatus ? { onStatus: options.onStatus } : {}) }, options.modelDir);
    return { spec: null, ...files, vad };
  }
  const spec = modelFor(options.choice, options.language);
  const settings: DownloadOptions = {
    dir: options.modelsDir ?? defaultModelsDir(),
    download: options.download,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.onStatus ? { onStatus: options.onStatus } : {}),
  };
  options.onStatus?.(`using ${spec.label} (${spec.license})`);
  const paths = await Promise.all(spec.files.map((file) => ensureFile(file, settings)));
  const vad = await ensureVad(settings);
  const [encoder, decoder, joiner, tokens] = paths as [string, string, string, string];
  return { spec, encoder, decoder, joiner, tokens, vad };
}

/** Reads a model file for tests and diagnostics. */
export async function readModelFile(path: string): Promise<Buffer> {
  return readFile(path);
}

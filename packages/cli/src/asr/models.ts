// The speech models the CLI uses: the same pinned English, Vietnamese and Silero VAD files as
// the Android app's Catalog.kt, downloaded once into the user's cache and verified by size and
// SHA-256 before use. A --model-dir can point at files already on disk.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { CliError } from '../errors.ts';

export interface ModelFile {
  dir: string;
  name: string;
  url: string;
  bytes: number;
  sha256: string;
}

export interface ModelSpec {
  id: string;
  label: string;
  language: 'en' | 'vi';
  license: string;
  files: ModelFile[];
}

/** Silero VAD, shared by both languages (stored once). */
export const VAD: ModelFile = {
  dir: 'silero-vad',
  name: 'silero_vad.onnx',
  url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx',
  bytes: 643854,
  sha256: '9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6',
};

const EN_BASE = 'https://huggingface.co/csukuangfj/sherpa-onnx-zipformer-small-en-2023-06-26/resolve/e8add5377a6cb7b629b5a0e08d6afe7a73442814/';
const VI_BASE = 'https://huggingface.co/g-group-ai-lab/gipformer1.5-68M-rnnt/resolve/dd9227dcd8705c13f33bdbe59728d546ab94480f/';

const hf = (base: string, dir: string, name: string, bytes: number, sha256: string): ModelFile => ({ dir, name, url: base + name, bytes, sha256 });

export const MODELS: Record<string, ModelSpec> = {
  'en-zipformer-small': {
    id: 'en-zipformer-small',
    label: 'English (Zipformer small)',
    language: 'en',
    license: 'Apache-2.0',
    files: [
      hf(EN_BASE, 'en-zipformer-small', 'encoder-epoch-99-avg-1.int8.onnx', 26015366, '3a6ac78a31cc2c60ca8c1e2e2f43c878fbbcaf051ada4900e0a42ef8ba53d375'),
      hf(EN_BASE, 'en-zipformer-small', 'decoder-epoch-99-avg-1.onnx', 2092621, '1621a13eaa7f6fc52380f025ee2a6a05b56a87754ab5a0f4f580a3928f3467a2'),
      hf(EN_BASE, 'en-zipformer-small', 'joiner-epoch-99-avg-1.int8.onnx', 259335, '6b183b6ec656e4d3ca6b86d0aeca992dac14df80aae6b416d7c068d0ff2bd4d7'),
      hf(EN_BASE, 'en-zipformer-small', 'tokens.txt', 5048, '49e3c2646595fd907228b3c6787069658f67b17377c60aeb8619c4551b2316fb'),
    ],
  },
  'vi-gipformer-1.5': {
    id: 'vi-gipformer-1.5',
    label: 'Vietnamese (Gipformer 1.5)',
    language: 'vi',
    license: 'MIT',
    files: [
      hf(VI_BASE, 'vi-gipformer-1.5', 'encoder.int8.onnx', 70876359, 'b528768939c7711a889be81a718ea7f2ee50d0d2d384d53f399e15b44bd9408c'),
      hf(VI_BASE, 'vi-gipformer-1.5', 'decoder.onnx', 5165084, 'ea584ee86d6f74191f934f8b950013adcb2c33483785aa8b1b44fff3a7b30069'),
      hf(VI_BASE, 'vi-gipformer-1.5', 'joiner.int8.onnx', 1033417, '12636559d135315f002a1e1b477077d415e888477378db0fd450aee5b21ac551'),
      hf(VI_BASE, 'vi-gipformer-1.5', 'tokens.txt', 25847, 'f536d03c2e95ebd2930cf0abec88e823bd17d3c1933da7ae6a82db3b80605e15'),
    ],
  },
};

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

/** A model directory laid out with the app's file names; VAD is looked for beside it first. */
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

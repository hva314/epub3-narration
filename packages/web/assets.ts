// Puts the speech engine and the model files into public/ before Vite serves or builds the site.
// They are never committed: the WebAssembly build comes from scripts/build-sherpa-wasm.sh and the
// models from the CLI's cache (or any folder laid out the same way), and every model file is
// checked against the size and SHA-256 pinned in core before it is copied. A build therefore
// cannot ship a model other than the pinned one.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
// A relative path: Vite bundles it into the config, while the package name would reach Node as .ts.
import { MODELS, VAD, type ModelFile } from '../core/src/asr/models.ts';
import type { Plugin } from 'vite';

/** The files of sherpa-onnx's vad-asr WebAssembly build the worker loads. */
export const ENGINE_FILES = ['sherpa-onnx-asr.js', 'sherpa-onnx-vad.js', 'sherpa-onnx-wasm-main-vad-asr.js', 'sherpa-onnx-wasm-main-vad-asr.wasm'];

export interface AssetOptions {
  /** Where the WebAssembly build is. */
  wasmDir: string;
  /** A models folder laid out like the CLI's cache: <dir>/<name> per pinned file. */
  modelsDir: string;
  /** The models the site offers. */
  models: string[];
  /** The site's public folder. */
  publicDir: string;
}

const cache = process.env['XDG_CACHE_HOME'] || join(homedir(), '.cache');

export function defaultAssetOptions(publicDir: string): AssetOptions {
  return {
    wasmDir: process.env['EPUB3_NARRATION_WASM'] || join(cache, 'epub3-narration', 'wasm-build', 'out'),
    modelsDir: process.env['EPUB3_NARRATION_MODELS'] || join(cache, 'epub3-narration', 'models'),
    models: (process.env['EPUB3_NARRATION_SITE_MODELS'] || 'en-zipformer-small').split(',').filter(Boolean),
    publicDir,
  };
}

async function sha256(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

async function sizeOf(path: string): Promise<number | null> {
  try {
    const info = await stat(path);
    return info.isFile() ? info.size : null;
  } catch {
    return null;
  }
}

/** Copies `from` to `to` unless `to` already has the same size (and hash, when one is given). */
async function place(from: string, to: string, expected?: ModelFile): Promise<void> {
  const size = await sizeOf(from);
  if (size === null) throw new Error(`${from} is missing`);
  if (expected) {
    if (size !== expected.bytes) throw new Error(`${from} is ${size} bytes, not the pinned ${expected.bytes}`);
    if ((await sha256(from)) !== expected.sha256) throw new Error(`${from} does not match its pinned SHA-256`);
  }
  if ((await sizeOf(to)) === size && (!expected || (await sha256(to)) === expected.sha256)) return;
  await copyFile(from, to);
}

export async function placeAssets(options: AssetOptions): Promise<void> {
  const engineDir = join(options.publicDir, 'engine');
  await mkdir(engineDir, { recursive: true });
  for (const name of ENGINE_FILES) await place(join(options.wasmDir, name), join(engineDir, name));
  const files: ModelFile[] = [VAD];
  for (const id of options.models) {
    const spec = MODELS[id];
    if (!spec) throw new Error(`unknown model ${id}; pinned models: ${Object.keys(MODELS).join(', ')}`);
    files.push(...spec.files);
  }
  for (const file of files) {
    await mkdir(join(options.publicDir, 'models', file.dir), { recursive: true });
    await place(join(options.modelsDir, file.dir, file.name), join(options.publicDir, 'models', file.dir, file.name), file);
  }
}

/** Runs placeAssets when Vite starts serving or building. */
export function siteAssets(options: AssetOptions): Plugin {
  return {
    name: 'site-assets',
    async buildStart() {
      try {
        await placeAssets(options);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        throw new Error(
          `the site's engine and model files are not ready: ${reason}. Build the engine with scripts/build-sherpa-wasm.sh, and let the CLI download the models once (epub3-narration transcribe <audio> --lang en fills its cache), or point EPUB3_NARRATION_WASM and EPUB3_NARRATION_MODELS at copies.`,
          { cause: error },
        );
      }
    },
  };
}

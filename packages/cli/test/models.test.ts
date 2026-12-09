import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MODELS, VAD, type ModelFile } from '@epub3-narration/core/asr';
import { defaultModelsDir, ensureFile, localModel, modelFor } from '../src/asr/models.ts';

const temps: string[] = [];

afterEach(async () => {
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function temp(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'epub3-narration-models-'));
  temps.push(dir);
  return dir;
}

describe('model catalog', () => {
  it('pins every file by URL revision, size and SHA-256', () => {
    for (const file of [VAD, ...Object.values(MODELS).flatMap((model) => model.files)]) {
      expect(file.url, `${file.name} url`).toMatch(/^https:\/\//);
      expect(file.url.endsWith(`/${file.name}`), `${file.name} url names the file`).toBe(true);
      // A Hugging Face file is pinned to a commit, never to a branch that can move.
      const pinned = !file.url.includes('huggingface.co') || /\/resolve\/[0-9a-f]{40}\//.test(file.url);
      expect(pinned, `${file.name} revision`).toBe(true);
      expect(Number.isInteger(file.bytes) && file.bytes > 0, `${file.name} size`).toBe(true);
      expect(file.sha256, `${file.name} sha`).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it('chooses a model from the language or the name', () => {
    expect(modelFor('auto', 'en').id).toBe('en-zipformer-small');
    expect(modelFor('auto', 'vi').id).toBe('vi-gipformer-1.5');
    expect(modelFor('en', 'vi').id).toBe('en-zipformer-small');
    expect(modelFor('vi-gipformer-1.5', 'en').id).toBe('vi-gipformer-1.5');
    expect(() => modelFor('nope', 'en')).toThrow(/unknown model/);
  });

  it('defaults to the XDG cache', () => {
    const old = process.env.XDG_CACHE_HOME;
    process.env.XDG_CACHE_HOME = '/tmp/xdg-test';
    expect(defaultModelsDir()).toBe('/tmp/xdg-test/epub3-narration/models');
    if (old === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = old;
  });
});

describe('model files', () => {
  const file: ModelFile = { dir: 'test', name: 'tiny.bin', url: 'https://example.test/tiny.bin', bytes: 4, sha256: '9f64a747e1b97f131fabb6b447296c9b6f0201e79fb3c5356e6c77e89b6a806a' };

  it('downloads, verifies and reuses a file', async () => {
    const dir = await temp();
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return new Response(Uint8Array.of(1, 2, 3, 4), { status: 200 });
    }) as typeof fetch;
    const path = await ensureFile(file, { dir, download: true, fetchImpl });
    expect(await readFile(path)).toEqual(Buffer.from([1, 2, 3, 4]));
    expect(calls).toBe(1);
    const again = await ensureFile(file, {
      dir,
      download: true,
      fetchImpl: (() => {
        throw new Error('should not fetch again');
      }) as typeof fetch,
    });
    expect(again).toBe(path);
  });

  it('refuses a mismatched download and a missing file with --no-download', async () => {
    const dir = await temp();
    const bad: ModelFile = { ...file, sha256: '0'.repeat(64) };
    await expect(
      ensureFile(bad, {
        dir,
        download: true,
        fetchImpl: (async () => new Response(Uint8Array.of(1, 2, 3, 4), { status: 200 })) as typeof fetch,
      }),
    ).rejects.toThrow(/SHA-256/);
    await expect(ensureFile(file, { dir, download: false })).rejects.toThrow(/missing/);
  });

  it('finds the files of a --model-dir', async () => {
    const dir = await temp();
    await Promise.all([
      writeFile(join(dir, 'encoder.int8.onnx'), 'e'),
      writeFile(join(dir, 'decoder.onnx'), 'd'),
      writeFile(join(dir, 'joiner.int8.onnx'), 'j'),
      writeFile(join(dir, 'tokens.txt'), 't'),
    ]);
    expect(await localModel(dir)).toEqual({
      encoder: join(dir, 'encoder.int8.onnx'),
      decoder: join(dir, 'decoder.onnx'),
      joiner: join(dir, 'joiner.int8.onnx'),
      tokens: join(dir, 'tokens.txt'),
    });
    await rm(join(dir, 'tokens.txt'));
    await expect(localModel(dir)).rejects.toThrow(/tokens\.txt/);
  });
});

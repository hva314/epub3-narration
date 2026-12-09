import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SaveError, stage } from '../src/save.ts';

// Stand-ins for the origin private file system and Web Locks, recording what the site opens.
interface FakeFile {
  chunks: Uint8Array[];
  closed: boolean;
  aborted: boolean;
}

let files: Map<string, FakeFile>;
let opened: string[];
let heldLocks: Set<string>;
let room: number;

beforeEach(() => {
  files = new Map();
  opened = [];
  heldLocks = new Set();
  room = 1 << 30;
  const root = {
    async getFileHandle(name: string, options?: { create?: boolean }) {
      if (!files.has(name)) {
        if (!options?.create) throw new DOMException('no such file', 'NotFoundError');
        files.set(name, { chunks: [], closed: false, aborted: false });
      }
      opened.push(`handle ${name}`);
      const file = files.get(name)!;
      return {
        async createWritable() {
          opened.push(`writable ${name}`);
          return {
            write: async (chunk: Uint8Array) => void file.chunks.push(new Uint8Array(chunk)),
            close: async () => void (file.closed = true),
            abort: async () => void (file.aborted = true),
          };
        },
        getFile: async () => new File(file.chunks as BlobPart[], name),
      };
    },
    removeEntry: async (name: string) => void files.delete(name),
  };
  vi.stubGlobal('navigator', {
    storage: { estimate: async () => ({ quota: room, usage: 0 }), getDirectory: async () => root },
    locks: {
      request(name: string, callback: () => Promise<void>) {
        heldLocks.add(name);
        return callback().then(() => void heldLocks.delete(name));
      },
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('stage', () => {
  it('opens no file until the first write, so nothing sits open while the audio is heard', async () => {
    const staged = await stage(100, 'abc');
    expect(opened).toEqual([]);
    expect(heldLocks).toEqual(new Set(['book-abc.epub']));

    await staged.write(new Uint8Array([1, 2]));
    await staged.write(new Uint8Array([3]));
    expect(opened).toEqual(['handle book-abc.epub', 'writable book-abc.epub']);

    const file = await staged.finish();
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    expect(files.get('book-abc.epub')!.closed).toBe(true);
  });

  it('opens one writable when writes start together', async () => {
    const staged = await stage(100, 'abc');
    await Promise.all([staged.write(new Uint8Array([1])), staged.write(new Uint8Array([2]))]);
    expect(opened.filter((step) => step.startsWith('writable'))).toHaveLength(1);
  });

  it('discards a book before its first write without creating it, and lets the lock go', async () => {
    const staged = await stage(100, 'abc');
    await staged.discard();
    expect(files.size).toBe(0);
    await vi.waitFor(() => expect(heldLocks.size).toBe(0));
  });

  it('aborts and removes a book stopped mid-write', async () => {
    const staged = await stage(100, 'abc');
    await staged.write(new Uint8Array([1]));
    const file = files.get('book-abc.epub')!;
    await staged.discard();
    expect(file.aborted).toBe(true);
    expect(files.has('book-abc.epub')).toBe(false);
  });

  it('refuses a book the browser has no room for', async () => {
    room = 10 * 1024 * 1024;
    await expect(stage(20 * 1024 * 1024, 'abc')).rejects.toThrow(SaveError);
    expect(heldLocks.size).toBe(0);
  });
});

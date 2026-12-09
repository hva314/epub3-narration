// Where the book is written while it is made: a file in the browser's private storage for this
// site (the origin private file system), which stays on this device, then handed over as a
// download. Every browser the site supports has it, and it keeps a large book out of memory.

const PREFIX = 'book-';

export interface Staged {
  /** Appends the next bytes of the book. */
  write(chunk: Uint8Array): Promise<void>;
  /** Closes the file and returns it, ready to download. */
  finish(): Promise<File>;
  /** Removes the file, finished or not. */
  discard(): Promise<void>;
}

export class SaveError extends Error {
  override name = 'SaveError';
}

const MB = 1024 * 1024;

/**
 * Removes the books earlier visits left behind (a closed tab, a crash). A tab holds a lock named
 * after each book it staged for as long as it may still save it, so another tab's are kept.
 */
export async function clearStaged(): Promise<void> {
  const root = await navigator.storage.getDirectory();
  const held = new Set(((await navigator.locks.query()).held ?? []).map((lock) => lock.name));
  const names: string[] = [];
  for await (const name of root.keys()) if (name.startsWith(PREFIX) && !held.has(name)) names.push(name);
  await Promise.all(names.map((name) => root.removeEntry(name).catch(() => undefined)));
}

/** Holds the lock `name` until the returned function is called. */
async function hold(name: string): Promise<() => void> {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  await new Promise<void>((granted) => {
    void navigator.locks.request(name, () => {
      granted();
      return released;
    });
  });
  return release;
}

/**
 * Readies a file for a book of about `bytes` bytes, after checking the browser will hold it; `id`
 * names it. The file is created at the first write, not here: Chromium drops a writable that sits
 * unused for about ten minutes in a private window, and listening to a long book takes longer.
 */
export async function stage(bytes: number, id: string): Promise<Staged> {
  const { quota, usage } = await navigator.storage.estimate();
  if (quota !== undefined && usage !== undefined && quota - usage < bytes) {
    throw new SaveError(`the browser has room for ${Math.floor((quota - usage) / MB)} MB of this site's files, and the book needs about ${Math.ceil(bytes / MB)} MB`);
  }
  const root = await navigator.storage.getDirectory();
  const name = `${PREFIX}${id}.epub`;
  const release = await hold(name);
  let file: Promise<{ handle: FileSystemFileHandle; writable: FileSystemWritableFileStream }> | null = null;
  const open = () =>
    (file ??= (async () => {
      const handle = await root.getFileHandle(name, { create: true });
      return { handle, writable: await handle.createWritable() };
    })());
  let writing = true;
  return {
    // The zip writer's chunks are on ordinary ArrayBuffers; copy anything else.
    async write(chunk) {
      const { writable } = await open();
      await writable.write(chunk.buffer instanceof ArrayBuffer ? (chunk as Uint8Array<ArrayBuffer>) : new Uint8Array(chunk));
    },
    async finish() {
      const { handle, writable } = await open();
      writing = false;
      await writable.close();
      return handle.getFile();
    },
    async discard() {
      if (file && writing) await file.then(({ writable }) => writable.abort()).catch(() => undefined);
      writing = false;
      await root.removeEntry(name).catch(() => undefined);
      release();
    },
  };
}

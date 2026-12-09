// B2b: a bare page that drives the engine, for the browser tests. The real interface replaces it.
import { Engine } from './engine/client.ts';

const audio = document.querySelector<HTMLInputElement>('#audio')!;
const start = document.querySelector<HTMLButtonElement>('#start')!;
const status = document.querySelector<HTMLElement>('#status')!;
const output = document.querySelector<HTMLElement>('#output')!;

const base = new URL(import.meta.env.BASE_URL, location.href).href;

start.addEventListener('click', async () => {
  const file = audio.files?.[0];
  if (!file) {
    status.textContent = 'Choose an MP3 first.';
    return;
  }
  start.disabled = true;
  output.textContent = '';
  const engine = new Engine({
    onStatus: (message) => (status.textContent = message),
    onProgress: (_track, ms) => (status.textContent = `heard ${Math.round(ms / 1000)} s`),
    onSegment: (_track, segment) => output.append(`${segment.text}\n`),
  });
  try {
    await engine.load(base, 'en-zipformer-small');
    const transcript = await engine.transcribe(0, file);
    status.textContent = `done: ${transcript.segments.length} passages, ${transcript.audioSec} s`;
    document.body.dataset['transcript'] = JSON.stringify(transcript);
  } catch (error) {
    status.textContent = `failed: ${error instanceof Error ? error.message : String(error)}`;
    document.body.dataset['error'] = status.textContent;
  } finally {
    engine.terminate();
    start.disabled = false;
  }
});

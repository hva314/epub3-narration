# focus-readalong

The desktop producer for Focus Reader's read-along books: it takes a **text EPUB (EPUB 2 or
EPUB 3)** and an **audiobook**, upgrades the book to EPUB 3, transcribes the audio locally,
aligns the narration to the book's sentences, and writes an **EPUB 3 with Media Overlays** that
the Android app imports and plays.

Run it from the repository:

```sh
pnpm install
pnpm readalong --help
pnpm readalong make "book.epub" --audio "book.m4b" -o "book (read-along).epub"
```

Requirements: Node ≥ 22.13, pnpm, and `ffmpeg` on `PATH` for transcription (not needed when every
track has `--transcript`). The first transcription downloads the pinned English or Vietnamese
model into `~/.cache/focus-readalong/models` (or `$XDG_CACHE_HOME/focus-readalong/models`).

## Commands

### `make`

```sh
focus-readalong make <book.epub> --audio <file> [--audio <file> ...] [options]
```

The one-command path: upgrade the book, extract sentences, transcribe any audio track without a
`--transcript`, align, build, verify and write `<book> (read-along).epub`.

While it transcribes, it checks that the recognised text is in the book and prints
`match so far: <n> sentences, <share> of words in the book` about once a minute of audio
(`--quiet` hides these lines). When almost none of the first few hundred words are in the book,
it warns on stderr that the audio does not seem to match, so a wrong `--audio` can be stopped with
Ctrl+C early. It goes on unless stopped, and says so if the book's text turns up later after
all (a long introduction). `make` and `align` also warn when the finished match finds most of the
audio to be another book's; the exit code stays 0.

### `align`

```sh
focus-readalong align <book.epub> --audio <file> [--audio <file> ...] \
  [--transcript <file> ...] -o <book.cues.json>
```

Does the same work as `make` up to the cue file. Useful when transcription is long: the cue file
can be reused by `build` without running ASR again.

### `build`

```sh
focus-readalong build <book.epub> --cues <book.cues.json> [-o <out.epub>]
```

Upgrades the book, checks the cue file's SHA-256 against it, builds the overlays and writes the
EPUB. No ffmpeg or speech model is used. `--audio` can replace the cue file's audio paths, in
order.

### `transcribe`

```sh
focus-readalong transcribe <audio> --lang en -o <transcript.json>
```

Writes one track's transcript. This is a cache/debug command; `make` and `align` do it
automatically.

## Options

| Option | Meaning |
|---|---|
| `-o, --output <path>` | Output file |
| `--audio <path>` | Audio file in book order; repeat for several tracks |
| `--transcript <path>` | Transcript for the matching `--audio`; repeat as needed |
| `--cues <path>` | Cue file for `build` |
| `--lang auto\|en\|vi` | Aligner language and ASR model language (default `auto`) |
| `--locale <bcp47>` | Sentence segmentation locale (default: the book's language) |
| `--model auto\|en\|vi\|id` | Speech model (`en-zipformer-small`, `vi-gipformer-1.5`) |
| `--model-dir <dir>` | Use model files already on disk (encoder*.onnx, decoder*.onnx, joiner*.onnx, tokens.txt) |
| `--models-dir <dir>` | Model cache directory |
| `--no-download` | Fail instead of downloading a missing model |
| `--no-asr` | Require a transcript for every audio file |
| `--threads <n>` | Recognizer threads (1–64, default 4) |
| `--narrator <name>` | `media:narrator` metadata |
| `--modified <ISO-8601>` | `dcterms:modified` and zip timestamps (default: now) |
| `--allow-different-book` | Build when the cue file's book SHA-256 differs |
| `--verify` / `--no-verify` | Run `scripts/readalong-inspect.mjs` on the result |
| `--force` | Replace an existing output |
| `--quiet`, `--verbose` | Less progress; stack traces on unexpected failures |

## Input book

- Unencrypted, reflowable EPUB 2 or EPUB 3 with text. Fixed-layout and DRM books are refused.
- EPUB 2 is upgraded deterministically: `version="3.0"`, a nav document generated from the NCX
  (or the spine), the NCX and `spine@toc` removed, required metadata repaired, and every text
  document normalized to UTF-8 XHTML.
- EPUB 3 is preserved except where a document needs repair.
- Audio must be MP3, M4A/M4B/MP4, Ogg/Opus or AAC. It is embedded stored (uncompressed) so the app
  plays it in place. Nothing is transcoded.

## Transcript formats

`--transcript` accepts:

- the app's transcript JSON: `segments[].startMs/endMs`, `words[].w/startMs/endMs`,
  `vad.atomsMs`;
- OpenAI Whisper JSON: `segments[].start/end`, `words[].word/start/end` in seconds;
- whisper.cpp JSON: `transcription[].offsets.from/to`;
- SRT and WebVTT (segment-level timing).

Word times give the most precise sentence spans; SRT/VTT still work through the aligner.

## Cue file

`align` writes a versioned JSON file:

```json
{
  "version": 1,
  "generator": "focus-readalong 0.1.0",
  "book": { "path": "book.epub", "sha256": "…", "title": "…" },
  "segmentationLocale": "en",
  "tracks": [{ "path": "book.m4b", "mediaType": "audio/mp4", "durationMs": 123456 }],
  "cues": [{ "id": "s3:12", "section": 3, "sentence": 12, "track": 0, "startMs": 1000, "endMs": 4200 }],
  "stats": { "sentences": 4812, "cued": 4790, "verdict": "…", "message": "…" }
}
```

`s3:12` is section 3 (spine position) and sentence 12 (`sentencesOf`). Track paths are relative to
the cue file. `build` refuses a cue file whose book SHA-256 does not match, so a changed book
cannot silently get the wrong narration.

## Output and verification

The output is always EPUB 3. Audio is stored, `mimetype` is the first entry, and the overlays'
`media:duration` values add up. Each file is written as `.part` and verified before it replaces
anything; a failure removes the part and leaves the previous output alone.

```sh
node scripts/readalong-inspect.mjs out.epub
scripts/epubcheck.sh out.epub   # with a JDK
```

## Limits

- Output is capped at 2 GiB (the in-memory zip writer); streaming ZIP64 is future work.
- Built-in models cover English and Vietnamese. Other languages need `--transcript` and may
  align poorly.
- The CLI's cue files are its own; the phone's CFI-keyed cue files are not imported.
- `--model-dir` with `--no-download` still needs `silero_vad.onnx` in that directory (or in the
  model cache).

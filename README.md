# epub3-narration

Turn an **EPUB** and its **audiobook** into an **EPUB 3 with Media Overlays**: a read-along
book where the sentence being narrated is highlighted as the audio plays, in any reading
system that supports EPUB 3 narration.

The tool transcribes the audiobook on your own computer, matches the narration to the book's
sentences, and writes the timing into the book as SMIL files. Your book and audio never leave
your machine; the only download is the speech model, once.

```sh
pnpm epub3-narration make "A Christmas Carol.epub" --audio "a-christmas-carol.m4b"
# → "A Christmas Carol (read-along).epub"
```

## Requirements

- Node.js 22.13 or later, and [pnpm](https://pnpm.io)
- `ffmpeg` on your `PATH`, to decode the audio for transcription (not needed when you bring your
  own transcripts, see `--transcript`)
- About 30 MB of disk for the English speech model (80 MB for Vietnamese), downloaded on first use

The speech engine, [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx), ships native builds for
Linux, macOS and Windows on x64 and arm64. The tool itself is tested on Linux.

## Install

```sh
git clone https://github.com/hva314/epub3-narration.git
cd epub3-narration
pnpm install
pnpm build
pnpm epub3-narration --help
```

## Quick start

One audiobook file:

```sh
pnpm epub3-narration make book.epub --audio book.m4b
```

An audiobook in several files, in book order:

```sh
pnpm epub3-narration make book.epub --audio 01.mp3 --audio 02.mp3 --audio 03.mp3
```

While it transcribes, it prints how much of what it hears is in the book
(`match so far: 56 sentences, 81% of words in the book`). If almost nothing matches after the
first few hundred words, it warns that the audio does not seem to be this book, so you can stop
it with Ctrl+C early.

## Commands

### `make`

```sh
epub3-narration make <book.epub> --audio <file> [--audio <file> ...] [options]
```

The one-command path: upgrade the book to EPUB 3 if needed, find its sentences, transcribe every
audio file that has no `--transcript`, align, build the overlays, check the result and write
`<book> (read-along).epub` next to the book.

### `align`

```sh
epub3-narration align <book.epub> --audio <file> [--audio <file> ...] \
  [--transcript <file> ...] -o <book.cues.json>
```

Does the same work as `make` up to the timing, and writes it as a cue file. Transcription is the
slow part; with a cue file, `build` can make the book again without it.

### `build`

```sh
epub3-narration build <book.epub> --cues <book.cues.json> [-o <out.epub>]
```

Builds the read-along EPUB from a cue file. No ffmpeg or speech model is used. It refuses a cue
file made for a different book (by SHA-256). `--audio` can replace the cue file's audio paths,
in order.

`build` lists the audio files it puts into the book, and only reads audio from the cue file's
own folder (or below it), so a cue file someone else made cannot copy your own recordings into
the book. If your audio is elsewhere, pass it with `--audio`, or use `--trust-cue-paths` for a
cue file you made yourself.

### `transcribe`

```sh
epub3-narration transcribe <audio> --lang en -o <transcript.json>
```

Writes one audio file's transcript, which `--transcript` can reuse later.

## Options

| Option | Meaning |
|---|---|
| `-o, --output <path>` | Output file |
| `--audio <path>` | Audio file in book order; repeat for several files |
| `--transcript <path>` | Transcript for the matching `--audio`; repeat as needed |
| `--cues <path>` | Cue file for `build` |
| `--lang auto\|en\|vi` | Aligner and speech-model language (default `auto`, from the book) |
| `--locale <bcp47>` | Sentence segmentation locale (default: the book's language) |
| `--model auto\|en\|vi\|<id>` | Speech model (`en-zipformer-small`, `vi-gipformer-1.5`) |
| `--model-dir <dir>` | Use model files already on disk (`encoder*.onnx`, `decoder*.onnx`, `joiner*.onnx`, `tokens.txt`) |
| `--models-dir <dir>` | Model cache (default `~/.cache/epub3-narration/models`, or under `$XDG_CACHE_HOME`) |
| `--no-download` | Fail instead of downloading a missing model |
| `--no-asr` | Require a transcript for every audio file |
| `--threads <n>` | Speech recognition threads (1–64, default 4) |
| `--narrator <name>` | `media:narrator` metadata |
| `--modified <ISO-8601>` | `dcterms:modified` and zip timestamps (default: now; set it for reproducible output) |
| `--allow-different-book` | Build even when the cue file's book SHA-256 differs |
| `--trust-cue-paths` | Let `build` read audio the cue file names outside its own folder |
| `--verify` / `--no-verify` | Check the finished file's zip layout and durations (default: on) |
| `--force` | Replace an existing output |
| `--quiet`, `--verbose` | Less progress; stack traces on unexpected failures |

## Input

- **Book:** an unencrypted, reflowable EPUB 2 or EPUB 3. Fixed-layout and DRM-protected books
  are refused. An EPUB 2 is upgraded to EPUB 3: a navigation document is generated from the NCX
  (or the spine), required metadata is repaired, and every text document becomes UTF-8 XHTML.
- **Audio:** MP3, M4A/M4B/MP4, Ogg/Opus or AAC. It is stored in the book as it is: nothing is
  re-encoded, so the quality is the audiobook's own. Other formats (WAV, FLAC, WMA…) need
  converting first, for example `ffmpeg -i in.flac -c:a aac -b:a 128k out.m4a`.
- **Languages:** the built-in speech models cover English and Vietnamese. For other languages,
  bring transcripts (`--transcript`); alignment may be weaker.

### Transcript formats

`--transcript` accepts:

- this tool's transcript JSON (from `transcribe`);
- OpenAI Whisper JSON (`segments[].start/end`, `words[].word/start/end`, in seconds);
- whisper.cpp JSON (`transcription[].offsets.from/to`);
- SRT and WebVTT (segment-level timing).

Word times give the most precise sentence timing; SRT and VTT still work through the aligner.

## Output

- Always EPUB 3. Each narrated chapter gets a SMIL file; each narrated sentence is wrapped in a
  `<span id>` that its SMIL `<par>` points at, with the audio clip's start and end.
- Audio files are stored uncompressed in the zip, so reading systems can play them in place.
- The file is written as `.part`, checked (mimetype first and stored, audio stored, CRCs, the
  overlays' `media:duration` values adding up), and only then renamed. A failed check leaves any
  earlier output alone.

You can check any read-along EPUB the same way, and with [EPUBCheck](https://www.w3.org/publishing/epubcheck/)
(needs Java):

```sh
node packages/cli/src/inspect.mjs "book (read-along).epub"
scripts/epubcheck.sh "book (read-along).epub"
```

### Cue file

`align` writes a versioned JSON file:

```json
{
  "version": 1,
  "generator": "epub3-narration 0.1.0",
  "book": { "path": "book.epub", "sha256": "…", "title": "…" },
  "segmentationLocale": "en",
  "tracks": [{ "path": "book.m4b", "mediaType": "audio/mp4", "durationMs": 123456 }],
  "cues": [{ "id": "s3:12", "section": 3, "sentence": 12, "track": 0, "startMs": 1000, "endMs": 4200 }],
  "stats": { "sentences": 4812, "cued": 4790, "verdict": "…", "message": "…" }
}
```

`s3:12` is section 3 (its spine position) and sentence 12. Track paths are relative to the cue
file.

## Limits

- The output is built in memory and capped at 2 GiB.
- `--model-dir` with `--no-download` still needs `silero_vad.onnx` in that folder or in the cache.

## Development

```sh
pnpm verify          # typecheck, lint, repo checks, unit tests with coverage, build
scripts/e2e-asr.sh   # end to end with real speech recognition (needs ffmpeg and Java)
```

`packages/core` holds the aligner and the EPUB 3 builder. It uses no Node APIs, so the same code
can run in a browser. `packages/cli` is the command-line tool around it.

## License

MIT, see [LICENSE](LICENSE). Third-party software and the speech models keep their own licenses:
see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

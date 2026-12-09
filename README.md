# epub3-narration

Turn an **EPUB** and its **audiobook** into an **EPUB 3 with Media Overlays**: a read-along
book where the sentence being narrated is highlighted as the audio plays, in reading systems
that support EPUB 3 narration.

**Try it in your browser: <https://hva314.github.io/epub3-narration/>**

The page makes the read-along book from an EPUB and its audiobook, with nothing to install. Your
book and audio are processed in the browser and never uploaded ([more](#in-your-browser)).

<p align="center">
  <img src="docs/img/read-along.gif" width="720" alt="A page of A Christmas Carol. As the narrator reads the first paragraph, each sentence is highlighted in turn, from 'Marley was dead: to begin with.' to 'Old Marley was as dead as a door-nail.'">
</p>
<p align="center"><sub>
  A book this tool made from <em>A Christmas Carol</em> (Project Gutenberg) and its LibriVox
  recording, playing in <a href="https://github.com/johnfactotum/foliate-js">foliate-js</a>.
  The frames are captured from the real playback (<code>pnpm readme-assets</code>), each shown
  for as long as the narrator takes to read its sentence.
</sub></p>

The command-line tool transcribes the audiobook on your own computer, matches the narration to
the book's sentences, and writes the timing into the book. Your book and audio never leave your
machine; the only download is the speech model, once.

## How it works

```mermaid
flowchart LR
  subgraph text ["Your EPUB"]
    epub["EPUB 2 or 3"] --> upgrade["Upgrade to EPUB 3<br/>if needed"] --> split["Split into<br/>sentences"]
  end
  subgraph speech ["Your audiobook"]
    audio["MP3, M4A, M4B,<br/>Ogg, AAC"] --> decode["Decode to 16 kHz<br/>(ffmpeg)"] --> vad["Find the speech<br/>(Silero VAD)"] --> asr["Recognise words<br/>and their times<br/>(sherpa-onnx)"]
  end
  transcript["Your transcripts<br/>(optional)"] -.-> align
  split --> align["Match the words<br/>to the sentences"]
  asr --> align
  align --> build["Wrap the sentences,<br/>write SMIL,<br/>update the package"]
  build --> out["EPUB 3 with<br/>Media Overlays"]
  align -.->|"align writes"| cues[("cue file")]
  cues -.->|"build reads"| build
```

Speech recognition gives words with times. The aligner finds where those words fall in the
book's text, so audio that is not in the book (an intro, closing credits) is passed over, a
chapter or passage the narrator skips does not throw off the timing of the rest, and numbers
printed as digits still match the words the narrator says. Each matched sentence gets the time span the
narrator spends on it.

### What it writes into the book

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/img/anatomy-dark.svg">
  <img src="docs/img/anatomy-light.svg" alt="One narrated sentence. In the chapter, 'Marley was dead: to begin with.' is wrapped in span id fr-s5. In readalong/0001.smil, a par element points at chapter.xhtml#fr-s5 and at audio/0001.mp3 from clipBegin 18.236s to clipEnd 20.060s. On the audio's waveform that clip sits between the sentences fr-s4 and fr-s6. In content.opf the chapter's item names its overlay, fr-ra-mo-0001, and media:active-class names the class readers add to the sentence being read.">
</picture>

<sub>One sentence from the sample book above, with its real values; only the chapter's file name
is shortened.</sub>

- Each narrated sentence is wrapped in a `<span>` with an id, and each narrated chapter links a
  small stylesheet (`readalong/readalong.css`) that colours the sentence being read. The words
  themselves do not change.
- Each chapter with narration gets a SMIL file: one `<par>` per sentence, pointing at the
  sentence and at the clip of the audio that reads it.
- The audio goes into the book as it is, not re-encoded, and stored without compression so
  reading systems can play it in place.
- The package (`content.opf`) links each chapter to its SMIL file, gives every duration, and
  names the CSS class that reading systems put on the sentence being read.

## In your browser

<https://hva314.github.io/epub3-narration/> makes the read-along book in your browser, with
nothing to install.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/img/site-dark.png">
    <img src="docs/img/site-light.png" width="720" alt="The site while it makes a book: on the left, the opening of A Christmas Carol with 'Scrooge signed it.' marked; on the right, step 3 listening to file 3 of 10, 8:59 of 29:57 heard, the words heard just now, and 114 of the book's sentences found so far.">
  </picture>
</p>

- **Input:** an EPUB and its audiobook as MP3, M4B, M4A or MP4 files. The page lists the files in
  name order (Chapter 2 before Chapter 10), and you can reorder them. Files with DRM cannot be
  read.
- **Language:** English books only, for now. For Vietnamese, use the command-line tool below.
- **Browsers:** desktop Chrome and Firefox, which the tests run in. Edge uses Chrome's engine
  but has not been tested, and neither has Safari.
- **Nothing is uploaded.** The page reads your files from your disk and does all the work in
  your browser. It downloads only its own files: the page, the speech engine and the English
  speech model, about 44 MB. Once the model has loaded, the page fetches nothing else while it
  makes the book: you can disconnect from the network and it will still finish.

To check, open your browser's developer tools on the Network tab before you start. Every request
is for a file under `hva314.github.io/epub3-narration/`; `blob:` entries are made by the page in
memory, not sent to a server.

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
alias epub3-narration="node '$PWD/packages/cli/bin/epub3-narration.mjs'"
epub3-narration --help
```

The alias lets you run the tool from any folder, with paths relative to where you are. It lasts
for this shell; add the same line to your shell's startup file (`~/.bashrc`, `~/.zshrc`) to keep
it. Without it, run `node <repo>/packages/cli/bin/epub3-narration.mjs` instead.

## Quick start

One audiobook file:

```sh
epub3-narration make book.epub --audio book.m4b
# → "book (read-along).epub"
```

An audiobook in several files, in book order:

```sh
epub3-narration make book.epub --audio 01.mp3 --audio 02.mp3 --audio 03.mp3
```

A real run, on the sample's first five minutes of audio (so only the first 66 sentences get
narration, and the result is marked partial):

<p align="center">
  <img src="docs/img/terminal.svg" alt="Terminal output of epub3-narration make carol.epub --audio stave1-5min.mp3: the book has 2232 sentences; the speech model downloads once; while transcribing it reports the match so far, rising from 68% to 81% of words found in the book; it writes the read-along EPUB with 66 cues and 285 s of narration.">
</p>

While it transcribes, it prints how much of what it hears is in the book (`match so far`). If
almost nothing matches after the first few hundred words, it warns that the audio does not seem
to be this book, so you can stop it with Ctrl+C early.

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
(needs Java). From the repo folder:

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

- The output must stay under 4 GiB, the most a zip without ZIP64 can hold. Audio streams from disk
  into the book, so memory use does not grow with the size of the audio.
- `--model-dir` with `--no-download` still needs `silero_vad.onnx` in that folder or in the cache.

## Reading systems

Media Overlays are part of the [EPUB 3 standard](https://www.w3.org/TR/epub-33/), but not every
reading system plays them. What has been tested so far:

| Reading system | Result |
|---|---|
| [foliate-js](https://github.com/johnfactotum/foliate-js), the e-book library used by [Foliate](https://github.com/johnfactotum/foliate) (commit `78914ae`, in Chromium) | Plays the narration and highlights each sentence in order: the animation above. `pnpm readme-assets` checks this every time it runs. |
| [EPUBCheck](https://www.w3.org/publishing/epubcheck/) 5.4.0 (a validator, not a reader) | No errors that the input book did not already have. Checked in CI. |

If you try the output in another reading system, an issue saying how it went is welcome.

## Development

```sh
pnpm verify            # typecheck, lint, repo checks, unit tests with coverage, build
scripts/e2e-asr.sh     # end to end with real speech recognition (needs ffmpeg and Java)
pnpm readme-assets     # rebuild the pictures in docs/img from the sample (needs ffmpeg and
                       # Playwright's Chromium: pnpm exec playwright install chromium)
```

`packages/core` holds everything that needs no Node APIs, so the same code can run in a browser:
reading and upgrading the EPUB, the aligner, the EPUB 3 builder and the streaming zip writer.
`packages/cli` is the command-line tool around it: files, ffmpeg and speech recognition.

The sample (`scripts/sample.sh`) is *A Christmas Carol* by Charles Dickens, the
[Project Gutenberg](https://www.gutenberg.org/ebooks/46) EPUB, with the
[LibriVox](https://librivox.org/) recording read by W. Blaine Dowler. Both are in the public
domain in the United States. They are downloaded and checked by SHA-256, never committed; only
the pictures made from them are.

## License

MIT, see [LICENSE](LICENSE). Third-party software and the speech models keep their own licenses:
see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

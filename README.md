# Pocket Reader

Turn a book or document into audio you can listen to, right in the browser. It reads PDF, EPUB, text, Markdown and HTML (or pasted text) aloud with the [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) voice model, running on your own device. Nothing is uploaded and there's no account or API key.

**Open it:** https://rn-os.github.io/pocket-reader/

## Using it

1. Open the link (on iPhone, Safari > Share > **Add to Home Screen** installs it).
2. Choose a file, or paste text. It's split into chapters and saved to your shelf on this device.
3. Press **Play**. It speaks a few sentences ahead of you, remembers where you stopped, and has speed (0.8× to 2.5×), voice and chapter controls.
4. **Download as audio files** makes an MP3 per chapter to play in any app, offline.

The first Play downloads the voice model once (Best, about 310 MB). After that it works offline. If a phone doesn't have the memory for Best, the app moves to Balanced (about 160 MB, sounds nearly the same) by itself. **Advanced** lets you choose the quality (Best, Balanced, Small) and the engine (CPU or GPU).

## Speed

Kokoro runs as fast as the device allows. On a recent Mac with the GPU engine it's typically several times faster than real time, so a 10-hour book takes a fraction of that to export. Phones use the CPU engine and run closer to real time, which is fine for listening as it goes. The page shows the measured speed while it works.

For a whole book, export on a computer, plugged in, with the screen on, then move the MP3s to your phone. The voice engine uses up to 4 cores. On computers with 8 or more cores, export also runs extra copies of the voice model side by side to use the remaining cores.

## How it works

- `text.js` cleans the text (footnote marks, links, page numbers, running heads), finds chapters and cuts them into sentence groups the model can say in one go.
- `parse.js` reads PDFs with PDF.js (using the PDF's bookmarks as chapters when it has them) and EPUBs with JSZip (spine order, chapter names from the table of contents).
- `tts-worker.js` runs kokoro-js in a Web Worker: WebGPU where available, otherwise WebAssembly. Listening requests jump ahead of export requests.
- `sw.js` caches the app for offline use and adds the cross-origin isolation headers GitHub Pages can't set, so the CPU engine can use more than one core.
- MP3s are encoded on the device with lamejs (mono, 64 kbps).

Credits and licenses are in `THIRD_PARTY_NOTICES.md`.

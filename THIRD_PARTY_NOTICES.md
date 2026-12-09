# Third-party notices

Pocket Reader's own code (`index.html`, `app.js`, `parse.js`, `text.js`, `tts-worker.js`, `sw.js`) is MIT-licensed. See `LICENSE`.

It ships these libraries in `vendor/`. They are unchanged except `kokoro.web.js`, whose final `export` statement also exports the bundled Transformers.js settings object (`Wg as transformersEnv`) so the app can set the thread count:

| File | Project | License |
|---|---|---|
| `kokoro.web.js` | [kokoro-js](https://github.com/hexgrad/kokoro) 1.2.1, bundling [Transformers.js](https://github.com/huggingface/transformers.js) 3.5.1, ONNX Runtime Web and [phonemizer](https://github.com/xenova/phonemizer) (eSpeak NG compiled to WebAssembly) | Apache-2.0 (kokoro-js, Transformers.js, phonemizer package), MIT (ONNX Runtime), GPL-3.0 (eSpeak NG) |
| `ort-wasm-simd-threaded.jsep.mjs`, `.wasm` | ONNX Runtime Web, from the Transformers.js 3.5.1 package | MIT |
| `pdf.min.mjs`, `pdf.worker.min.mjs` | [PDF.js](https://github.com/mozilla/pdf.js) 4.10.38 | Apache-2.0 |
| `jszip.min.js` | [JSZip](https://github.com/Stuk/jszip) 3.10.1 | MIT (dual MIT / GPL-3.0; used under MIT) |
| `lame.min.js` | [lamejs](https://github.com/zhuker/lamejs) | LGPL-3.0 |

Because the bundled phonemizer includes eSpeak NG (GPL-3.0), this site as distributed is offered under terms compatible with GPL-3.0; the MIT license of Pocket Reader's own code is GPL-compatible. Source for every component is linked above.

The voice model, [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) by hexgrad (ONNX build: `onnx-community/Kokoro-82M-v1.0-ONNX`), is Apache-2.0. It is not stored in this repository; the page downloads it from Hugging Face the first time and the browser keeps it.

License texts are in `licenses/`.

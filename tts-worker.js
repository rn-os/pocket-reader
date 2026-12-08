// Pocket Reader voice worker: runs Kokoro-82M (via kokoro-js) off the main thread.
// Playback requests jump ahead of download (export) requests.
// Pinned, vendored versions (must stay together): kokoro-js 1.2.1, which bundles Transformers.js 3.5.1
// and ONNX Runtime Web 1.22.0-dev.20250409-89f8206ba4. vendor/ort-wasm-simd-threaded.jsep.{mjs,wasm}
// come from the Transformers.js 3.5.1 package and must match that ONNX Runtime build.
import { KokoroTTS, env } from './vendor/kokoro.web.js';

const MODEL = 'onnx-community/Kokoro-82M-v1.0-ONNX';
const WASM_PATHS = new URL('./vendor/', self.location.href).href;
const WANT_THREADS = self.crossOriginIsolated ? Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1)) : 1;

// kokoro-js exports its own small `env` with only a `wasmPaths` setter, not Transformers.js's env,
// so `env.backends.onnx` doesn't exist. Every engine setting goes through these guards so a missing
// object can never stop the worker from loading.
function ortWasmEnv() {
  try { return (env && env.backends && env.backends.onnx && env.backends.onnx.wasm) || null; } catch (e) { return null; }
}
function configureOnnx() {
  try { if (env && 'wasmPaths' in env) env.wasmPaths = WASM_PATHS; } catch (e) { /* bundle may not have ONNX set up yet */ }
  const w = ortWasmEnv();
  if (w) {
    try { w.wasmPaths = WASM_PATHS; } catch (e) {}
    try { w.numThreads = WANT_THREADS; } catch (e) {}
    try { w.proxy = false; } catch (e) {}
  }
}
// Threads ONNX Runtime will actually use: the value set above if it could be set, otherwise its own
// default (half the cores, at most 4, and 1 without cross-origin isolation).
function threadCount() {
  const w = ortWasmEnv();
  if (w && Number.isInteger(w.numThreads) && w.numThreads > 0) return w.numThreads;
  return self.crossOriginIsolated ? Math.min(4, Math.ceil((navigator.hardwareConcurrency || 1) / 2)) : 1;
}
configureOnnx();

let tts = null, loading = null, engine = null;
const high = [], low = [];
let busy = false;

async function load(want) {
  if (tts) return engine;
  if (loading) return loading;
  loading = (async () => {
    const progress = (p) => {
      if (p.status === 'progress' && p.total) self.postMessage({ type: 'progress', file: p.file, loaded: p.loaded, total: p.total });
    };
    let useGpu = false;
    if (want !== 'cpu' && 'gpu' in navigator) {
      try { useGpu = !!(await navigator.gpu.requestAdapter()); } catch (e) { useGpu = false; }
    }
    if (useGpu) {
      try {
        tts = await KokoroTTS.from_pretrained(MODEL, { dtype: 'fp32', device: 'webgpu', progress_callback: progress });
        engine = 'GPU';
      } catch (e) {
        self.postMessage({ type: 'note', text: 'The GPU engine didn’t start here, so I’m using the CPU engine.' });
        tts = null;
      }
    }
    if (!tts) {
      configureOnnx();
      tts = await KokoroTTS.from_pretrained(MODEL, { dtype: 'q8', device: 'wasm', progress_callback: progress });
      engine = 'CPU';
    }
    return engine;
  })();
  try { return await loading; } finally { loading = null; }
}

async function pump() {
  if (busy) return;
  busy = true;
  try {
    while (high.length || low.length) {
      const job = high.length ? high.shift() : low.shift();
      jobs.delete(job.id);
      if (job.cancelled) continue;
      const t0 = performance.now();
      try {
        const out = await tts.generate(job.text, { voice: job.voice, speed: 1 });
        const pcm = out.audio instanceof Float32Array ? out.audio : new Float32Array(out.audio);
        const secs = (performance.now() - t0) / 1000;
        self.postMessage({ type: 'audio', id: job.id, pcm, sr: out.sampling_rate, genSecs: secs }, [pcm.buffer]);
      } catch (e) {
        self.postMessage({ type: 'error', id: job.id, message: e && e.message ? e.message : String(e) });
      }
    }
  } finally { busy = false; }
}

const jobs = new Map();
self.onmessage = async (e) => {
  const m = e.data;
  if (m.type === 'load') {
    try {
      const eng = await load(m.engine);
      self.postMessage({ type: 'ready', engine: eng, threads: threadCount(), isolated: !!self.crossOriginIsolated });
    } catch (err) {
      self.postMessage({ type: 'fatal', message: err && err.message ? err.message : String(err) });
    }
  } else if (m.type === 'gen') {
    const job = { id: m.id, text: m.text, voice: m.voice, cancelled: false };
    jobs.set(m.id, job);
    (m.priority === 'low' ? low : high).push(job);
    if (!tts) { try { await load(m.engine); } catch (err) { self.postMessage({ type: 'error', id: m.id, message: String(err && err.message || err) }); return; } }
    pump();
  } else if (m.type === 'cancel') {
    for (const id of m.ids) { const j = jobs.get(id); if (j) j.cancelled = true; jobs.delete(id); }
  }
};

// Pocket Reader voice worker: runs Kokoro-82M (via kokoro-js) off the main thread.
// Playback requests jump ahead of download (export) requests.
// Pinned, vendored versions (must stay together): kokoro-js 1.2.1, which bundles Transformers.js 3.5.1
// and ONNX Runtime Web 1.22.0-dev.20250409-89f8206ba4. vendor/ort-wasm-simd-threaded.jsep.{mjs,wasm}
// come from the Transformers.js 3.5.1 package and must match that ONNX Runtime build.
// vendor/kokoro.web.js has one change: it also exports Transformers.js's env as `transformersEnv`,
// so the thread count can be set. Every lookup below is guarded, so an unpatched copy still works.
import * as kokoro from './vendor/kokoro.web.js';

const { KokoroTTS, env } = kokoro;
const tenv = kokoro.transformersEnv || null;
const MODEL = 'onnx-community/Kokoro-82M-v1.0-ONNX';
const WASM_PATHS = new URL('./vendor/', self.location.href).href;
const THREADS = Number(new URL(self.location.href).searchParams.get('threads')) || 0;

function ortWasmEnv() {
  for (const e of [tenv, env]) {
    try { const w = e && e.backends && e.backends.onnx && e.backends.onnx.wasm; if (w) return w; } catch (err) {}
  }
  return null;
}
function configureOnnx() {
  try { if (env && 'wasmPaths' in env) env.wasmPaths = WASM_PATHS; } catch (e) {}
  const w = ortWasmEnv();
  if (!w) return;
  try { w.wasmPaths = WASM_PATHS; } catch (e) {}
  try { w.proxy = false; } catch (e) {}
  if (THREADS > 0) try { w.numThreads = self.crossOriginIsolated ? THREADS : 1; } catch (e) {}
}
// Threads ONNX Runtime uses: the value set above, otherwise its own default.
function threadCount() {
  const w = ortWasmEnv();
  if (w && Number.isInteger(w.numThreads) && w.numThreads > 0) return w.numThreads;
  return self.crossOriginIsolated ? Math.min(4, Math.ceil((navigator.hardwareConcurrency || 1) / 2)) : 1;
}
configureOnnx();

const LABEL = { fp32: 'Best quality', fp16: 'Balanced', q8: 'Small download' };
let tts = null, loading = null, engine = null, quality = null;
const high = [], low = [];
let busy = false;

// plan: what to try, best first, e.g. ['GPU:fp32', 'CPU:fp32', 'CPU:fp16', 'CPU:q8'].
// The page decides it (device, settings, and anything that crashed this device before).
async function load(plan) {
  if (tts) return engine;
  if (loading) return loading;
  plan = Array.isArray(plan) && plan.length ? plan : ['CPU:q8'];
  loading = (async () => {
    let key = null, lastErr = null;
    const progress = (p) => {
      if (p.status === 'progress' && p.total) self.postMessage({ type: 'progress', file: p.file, loaded: p.loaded, total: p.total });
      if (p.status === 'done' && /^onnx\//.test(p.file || '')) self.postMessage({ type: 'loading', key });
    };
    for (let i = 0; i < plan.length && !tts; i++) {
      key = plan[i];
      const [dev, dtype] = key.split(':');
      if (dev === 'GPU') {
        let ok = false;
        try { ok = 'gpu' in navigator && !!(await navigator.gpu.requestAdapter()); } catch (e) {}
        if (!ok) continue;
      }
      // Sent before the download starts, so the page remembers the attempt even if the device
      // runs out of memory and closes the page without an error.
      self.postMessage({ type: 'attempt', key });
      try {
        configureOnnx();
        tts = await KokoroTTS.from_pretrained(MODEL, { dtype, device: dev === 'GPU' ? 'webgpu' : 'wasm', progress_callback: progress });
        engine = dev; quality = dtype;
      } catch (e) {
        lastErr = e; tts = null;
        if (i < plan.length - 1) self.postMessage({ type: 'note', text: dev === 'GPU' ? 'The GPU engine didn’t start here, so I’m using the CPU engine.' : `${LABEL[dtype]} didn’t fit on this device, trying a smaller voice model…` });
      }
    }
    if (!tts) throw lastErr || new Error('The voice model could not start.');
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
      const eng = await load(m.plan);
      self.postMessage({ type: 'ready', engine: eng, threads: threadCount(), quality, qualityLabel: LABEL[quality], key: engine + ':' + quality, isolated: !!self.crossOriginIsolated });
    } catch (err) {
      self.postMessage({ type: 'fatal', message: err && err.message ? err.message : String(err) });
    }
  } else if (m.type === 'gen') {
    const job = { id: m.id, text: m.text, voice: m.voice, cancelled: false };
    jobs.set(m.id, job);
    (m.priority === 'low' ? low : high).push(job);
    if (!tts) { try { await load(m.plan); } catch (err) { self.postMessage({ type: 'error', id: m.id, message: String(err && err.message || err) }); return; } }
    pump();
  } else if (m.type === 'cancel') {
    for (const id of m.ids) { const j = jobs.get(id); if (j) j.cancelled = true; jobs.delete(id); }
  }
};

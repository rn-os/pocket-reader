// Pocket Reader: shelf, player and downloads.
import { readDocument, fromText } from './parse.js';
import { segments, estimateSeconds, fmtDuration, safeName, wordCount } from './text.js';

const $ = (id) => document.getElementById(id);
const setText = (id, t) => { $(id).textContent = t; };
const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const settings = Object.assign({ speed: 1, voice: 'af_heart', engine: 'auto', quality: 'best' }, JSON.parse(localStorage.getItem('pr-settings') || '{}'));
const saveSettings = () => localStorage.setItem('pr-settings', JSON.stringify(settings));
// Crash memory: iPhones can kill a tab that runs out of memory without any error. 'pr-try' is set
// once the model file is downloaded and cleared after the first sentence is spoken; if it is still
// set at the next start, that engine and quality crashed this device, so it is skipped from now on.
const avoid = JSON.parse(localStorage.getItem('pr-avoid') || '[]');
{ const t = localStorage.getItem('pr-try'); if (t) { if (!avoid.includes(t)) avoid.push(t); localStorage.setItem('pr-avoid', JSON.stringify(avoid)); localStorage.removeItem('pr-try'); } }
let tryKey = null;

// ---------- storage ----------
const dbp = new Promise((res, rej) => {
  const r = indexedDB.open('pocket-reader', 1);
  r.onupgradeneeded = () => { const db = r.result; db.createObjectStore('books', { keyPath: 'id' }); db.createObjectStore('pos', { keyPath: 'id' }); };
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
});
async function store(name, mode, fn) {
  const db = await dbp;
  return new Promise((res, rej) => {
    const tx = db.transaction(name, mode); const st = tx.objectStore(name); let out;
    const req = fn(st); if (req) req.onsuccess = () => { out = req.result; };
    tx.oncomplete = () => res(out); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error);
  });
}
const getAll = (n) => store(n, 'readonly', (s) => s.getAll());
const getOne = (n, id) => store(n, 'readonly', (s) => s.get(id));
const put = (n, v) => store(n, 'readwrite', (s) => s.put(v));
const del = (n, id) => store(n, 'readwrite', (s) => s.delete(id));

// ---------- voice worker ----------
let worker = null, nextId = 1, engineName = null, modelReady = false;
const pending = new Map();
let audioSecs = 0, genSecs = 0; // measured speed
const dlFiles = new Map();

function rtf() { return genSecs > 0.5 ? audioSecs / genSecs : null; }
function showSpeed() {
  const r = rtf();
  setText('rtf', !r ? '' : r >= 1 ? `Speaking ${r.toFixed(1)}× faster than real time` : `Speaking at ${r.toFixed(1)}× real-time speed`);
}
function startWorker() {
  if (worker) return;
  worker = new Worker(new URL('./tts-worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (e) => {
    const m = e.data;
    if (m.type === 'progress') {
      dlFiles.set(m.file, m); let l = 0, t = 0; for (const f of dlFiles.values()) { l += f.loaded; t += f.total; }
      $('dlBar').hidden = false; $('dlFill').style.width = (t ? (l / t) * 100 : 0) + '%';
      setText('engineInfo', `Downloading the voice model: ${(l / 1048576).toFixed(0)} of ${(t / 1048576).toFixed(0)} MB`);
    } else if (m.type === 'ready') {
      modelReady = true; engineName = `${m.engine} · ${m.qualityLabel}${m.engine === 'CPU' && m.threads > 1 ? ` (${m.threads} threads)` : ''}`; $('dlBar').hidden = true;
      setText('engineInfo', `Kokoro on ${engineName}`);
    } else if (m.type === 'trying') {
      tryKey = m.key; localStorage.setItem('pr-try', m.key);
    } else if (m.type === 'note') {
      setText('engineInfo', m.text);
    } else if (m.type === 'fatal') {
      showErr('readErr', 'The voice model couldn’t load: ' + m.message + '. Check your connection, then reload the page.');
      for (const p of pending.values()) p.reject(new Error(m.message)); pending.clear();
    } else if (m.type === 'audio' || m.type === 'error') {
      const p = pending.get(m.id); if (!p) return; pending.delete(m.id);
      if (m.type === 'error') { p.reject(new Error(m.message)); return; }
      if (tryKey) { localStorage.removeItem('pr-try'); tryKey = null; }
      audioSecs += m.pcm.length / m.sr; genSecs += m.genSecs; showSpeed();
      p.resolve({ pcm: m.pcm, sr: m.sr });
    }
  };
  worker.onerror = (e) => showErr('readErr', 'The voice engine stopped: ' + (e.message || 'unknown error') + '. Reload the page to try again.');
  worker.postMessage({ type: 'load', engine: settings.engine, quality: settings.quality, avoid });
}
function gen(text, voice, priority = 'high') {
  startWorker();
  const id = nextId++;
  const promise = new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
  worker.postMessage({ type: 'gen', id, text, voice, priority, engine: settings.engine, quality: settings.quality, avoid });
  return { id, promise };
}
function cancel(ids) {
  if (!ids.length || !worker) return;
  worker.postMessage({ type: 'cancel', ids });
  for (const id of ids) { const p = pending.get(id); if (p) { pending.delete(id); p.reject(new Error('cancelled')); } }
}

// ---------- audio helpers ----------
function wavBlob(pcm, sr) {
  const n = pcm.length, b = new ArrayBuffer(44 + n * 2), v = new DataView(b);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
  const out = new Int16Array(b, 44);
  for (let i = 0; i < n; i++) out[i] = Math.max(-1, Math.min(1, pcm[i])) * 32767;
  return new Blob([b], { type: 'audio/wav' });
}
const SILENT = URL.createObjectURL(wavBlob(new Float32Array(2400), 24000));
let wakeLock = null;
async function keepAwake(on) {
  try {
    if (on && !wakeLock && navigator.wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); }
    if (!on && wakeLock && !exporting && state !== 'playing') { await wakeLock.release(); wakeLock = null; }
  } catch (e) { wakeLock = null; }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && (exporting || state === 'playing')) keepAwake(true); });

// ---------- shelf ----------
let book = null, ch = 0, segs = [], seg = 0;
async function renderShelf() {
  const books = (await getAll('books')).sort((a, b) => (b.opened || 0) - (a.opened || 0));
  const poss = new Map((await getAll('pos')).map((p) => [p.id, p]));
  const box = $('shelf'); box.textContent = '';
  $('shelfCard').hidden = !books.length;
  for (const b of books) {
    const p = poss.get(b.id) || { ch: 0 };
    const total = b.chapters.reduce((s, c) => s + estimateSeconds(c.text), 0);
    const left = b.chapters.slice(p.ch).reduce((s, c) => s + estimateSeconds(c.text), 0);
    const row = document.createElement('div'); row.className = 'book';
    const info = document.createElement('div'); info.className = 'info'; info.tabIndex = 0; info.setAttribute('role', 'button');
    const t = document.createElement('div'); t.className = 't'; t.textContent = b.title;
    const m = document.createElement('div'); m.className = 'm';
    m.textContent = `${b.chapters.length} chapter${b.chapters.length === 1 ? '' : 's'} · ${p.ch ? `on chapter ${p.ch + 1}, about ${fmtDuration(left)} left` : `about ${fmtDuration(total)} at 1×`}`;
    info.append(t, m);
    info.addEventListener('click', () => openBook(b.id));
    info.addEventListener('keydown', (e) => { if (e.key === 'Enter') openBook(b.id); });
    const x = document.createElement('button'); x.textContent = 'Remove'; x.setAttribute('aria-label', 'Remove ' + b.title);
    x.addEventListener('click', async () => { if (confirm(`Remove “${b.title}” from your shelf?`)) { await del('books', b.id); await del('pos', b.id); renderShelf(); } });
    row.append(info, x); box.append(row);
  }
}
async function addBook(parsed) {
  const id = 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  await put('books', { id, title: parsed.title, chapters: parsed.chapters, added: Date.now(), opened: Date.now() });
  await put('pos', { id, ch: 0, seg: 0 });
  return id;
}
function showErr(id, msg) { const b = $(id); b.textContent = msg; b.hidden = !msg; }

$('file').addEventListener('change', async (e) => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  showErr('homeErr', ''); setText('openStatus', `Reading ${f.name}…`); $('light').classList.add('on');
  try { const parsed = await readDocument(f); setText('openStatus', ''); openBook(await addBook(parsed)); }
  catch (err) { setText('openStatus', ''); showErr('homeErr', 'Couldn’t read that file. ' + (err && err.message ? err.message : String(err))); }
  finally { $('light').classList.remove('on'); }
});
$('pasteGo').addEventListener('click', async () => {
  const t = $('paste').value; if (!wordCount(t)) return;
  try { const parsed = fromText(t, $('pasteTitle').value.trim() || t.trim().split('\n')[0].slice(0, 60)); $('paste').value = ''; $('pasteTitle').value = ''; openBook(await addBook(parsed)); }
  catch (err) { showErr('homeErr', err.message); }
});

// ---------- reader ----------
async function openBook(id) {
  const b = await getOne('books', id); if (!b) return;
  b.opened = Date.now(); put('books', b);
  book = b;
  const p = (await getOne('pos', id)) || { ch: 0, seg: 0 };
  const sel = $('chapter'); sel.textContent = '';
  b.chapters.forEach((c, i) => { const o = document.createElement('option'); o.value = i; o.textContent = `${i + 1}. ${c.title}`.slice(0, 90); sel.append(o); });
  setText('bookTitle', b.title);
  const total = b.chapters.reduce((s, c) => s + estimateSeconds(c.text), 0);
  setText('bookMeta', `${b.chapters.length} chapter${b.chapters.length === 1 ? '' : 's'} · about ${fmtDuration(total)} at 1×`);
  $('files').textContent = ''; showErr('readErr', '');
  cancel([...clips.values()].map((g) => g.id)); clips.clear(); segs = [];
  $('home').hidden = true; $('reader').hidden = false; window.scrollTo(0, 0);
  history.pushState({ book: id }, '', '#' + id);
  jump(Math.min(p.ch, b.chapters.length - 1), p.seg || 0, false);
  startWorker();
}
function closeBook() {
  stopPlayback(); if (exporting) exportStop = true;
  book = null; $('reader').hidden = true; $('home').hidden = false; renderShelf();
}
$('backBtn').addEventListener('click', () => { if (location.hash) history.back(); else closeBook(); });
window.addEventListener('popstate', () => { if (!location.hash && book) closeBook(); });

function loadChapter(i) {
  ch = i; segs = segments(book.chapters[i].text);
  if (!segs.length) segs = ['(This chapter has no readable text.)'];
  $('chapter').value = String(i);
}
function renderNow() {
  const box = $('now'); box.textContent = '';
  const before = document.createElement('span'); before.className = 'done'; before.textContent = seg > 0 ? segs[seg - 1] + ' ' : '';
  const cur = document.createElement('mark'); cur.textContent = segs[seg] || '';
  const after = document.createElement('span'); after.textContent = segs[seg + 1] ? ' ' + segs[seg + 1] : '';
  box.append(before, cur, after);
  $('chapFill').style.width = (segs.length ? (seg / segs.length) * 100 : 0) + '%';
  setText('chapPos', `Chapter ${ch + 1} of ${book.chapters.length}`);
  const left = segs.slice(seg).reduce((s, x) => s + estimateSeconds(x), 0) / settings.speed;
  setText('chapLeft', `${fmtDuration(left)} left in chapter`);
  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({ title: book.chapters[ch].title, artist: book.title, album: 'Pocket Reader', artwork: [{ src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' }] });
  }
}
let posTimer = null;
function savePos() {
  clearTimeout(posTimer);
  const id = book && book.id, c = ch, s = seg;
  posTimer = setTimeout(() => { if (id) put('pos', { id, ch: c, seg: s, updated: Date.now() }); }, 400);
}

// Clip cache: key -> { id, promise }. Kept to a small window around the current spot.
const clips = new Map();
const key = (c, s, v) => `${c}|${s}|${v}`;
function clip(c, s, priority = 'high') {
  const k = key(c, s, settings.voice);
  if (!clips.has(k)) {
    const text = c === ch ? segs[s] : segments(book.chapters[c].text)[s];
    const g = gen(text, settings.voice, priority);
    g.promise.catch(() => clips.delete(k));
    clips.set(k, g);
  }
  return clips.get(k);
}
function trimClips() {
  const keep = new Set();
  for (let i = -2; i <= AHEAD + 1; i++) keep.add(key(ch, seg + i, settings.voice));
  const drop = [];
  for (const [k, g] of clips) if (!keep.has(k)) { drop.push(g.id); clips.delete(k); }
  cancel(drop);
}
const AHEAD = 4;
function prefetch() {
  for (let i = 1; i <= AHEAD && seg + i < segs.length; i++) clip(ch, seg + i);
}

// Playback state machine: 'stopped' | 'playing' | 'paused'.
let state = 'stopped', loopToken = 0, endClip = null;
const audio = $('audio');
function setPlayButton() {
  const playing = state === 'playing';
  $('play').innerHTML = playing ? '&#10073;&#10073; Pause' : '&#9654;&#xFE0E; Play';
  $('play').setAttribute('aria-label', playing ? 'Pause' : 'Play');
  $('light').classList.toggle('on', playing);
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = playing ? 'playing' : (state === 'paused' ? 'paused' : 'none');
}
function playClip(url) {
  return new Promise((resolve, reject) => {
    const done = (how) => { audio.removeEventListener('ended', onEnd); endClip = null; resolve(how); };
    const onEnd = () => done('ended');
    audio.addEventListener('ended', onEnd);
    endClip = done;
    audio.src = url; audio.preservesPitch = true; audio.playbackRate = settings.speed;
    audio.play().then(() => { audio.playbackRate = settings.speed; }).catch((e) => { audio.removeEventListener('ended', onEnd); endClip = null; reject(e); });
  });
}
async function loop() {
  const token = ++loopToken;
  let lastUrl = null;
  try {
    while (book && token === loopToken && state === 'playing') {
      renderNow(); savePos();
      const g = clip(ch, seg);
      prefetch();
      let r;
      const t = setTimeout(() => { if (token === loopToken) setText('engineInfo', modelReady ? 'Getting the next part ready…' : (engineName ? 'Getting ready…' : $('engineInfo').textContent)); }, 400);
      try { r = await g.promise; } finally { clearTimeout(t); }
      if (token !== loopToken || state !== 'playing') return;
      if (modelReady && engineName) setText('engineInfo', `Kokoro on ${engineName}`);
      if (lastUrl) URL.revokeObjectURL(lastUrl);
      lastUrl = URL.createObjectURL(wavBlob(r.pcm, r.sr));
      const how = await playClip(lastUrl);
      if (how !== 'ended' || token !== loopToken) return;
      if (seg + 1 < segs.length) { seg++; }
      else if (ch + 1 < book.chapters.length) { cancel([...clips.values()].map((g) => g.id)); clips.clear(); loadChapter(ch + 1); seg = 0; await new Promise((r2) => setTimeout(r2, 700)); }
      else { state = 'stopped'; seg = 0; renderNow(); savePos(); setPlayButton(); setText('engineInfo', 'Finished the book.'); keepAwake(false); return; }
      trimClips();
    }
  } catch (e) {
    if (token !== loopToken || (e && e.message === 'cancelled')) return;
    state = 'stopped'; setPlayButton();
    if (e && e.name === 'NotAllowedError') setText('engineInfo', 'Tap Play to keep listening.');
    else showErr('readErr', 'Playback stopped: ' + (e && e.message ? e.message : String(e)));
  }
}
function play() {
  if (!book) return;
  if (state === 'paused' && endClip && audio.src) { state = 'playing'; audio.playbackRate = settings.speed; audio.play().catch(() => {}); setPlayButton(); keepAwake(true); return; }
  // Unlock audio inside the tap (iPhone needs this before anything slow happens).
  audio.src = SILENT; audio.play().catch(() => {});
  state = 'playing'; setPlayButton(); keepAwake(true); showErr('readErr', '');
  loop();
}
function pause() { if (state !== 'playing') return; state = 'paused'; audio.pause(); setPlayButton(); savePos(); keepAwake(false); }
function stopPlayback() { loopToken++; state = 'stopped'; if (endClip) endClip('stopped'); audio.pause(); setPlayButton(); keepAwake(false); }
function jump(c, s, keepPlaying = true) {
  const wasPlaying = state === 'playing';
  loopToken++; if (endClip) endClip('stopped'); audio.pause();
  if (c !== ch || !segs.length || !book.chapters[ch]) { loadChapter(c); }
  seg = Math.max(0, Math.min(s, segs.length - 1));
  trimClips(); renderNow(); savePos();
  if (wasPlaying && keepPlaying) { state = 'playing'; setPlayButton(); loop(); }
  else { state = 'stopped'; setPlayButton(); }
}
$('play').addEventListener('click', () => (state === 'playing' ? pause() : play()));
$('back').addEventListener('click', () => {
  if (state !== 'stopped' && audio.currentTime > 2.5 && endClip) { audio.currentTime = 0; return; }
  if (seg > 0) jump(ch, seg - 1); else if (ch > 0) { const prev = segments(book.chapters[ch - 1].text).length; jump(ch - 1, prev - 1); }
});
$('fwd').addEventListener('click', () => { if (seg + 1 < segs.length) jump(ch, seg + 1); else if (ch + 1 < book.chapters.length) jump(ch + 1, 0); });
$('prevCh').addEventListener('click', () => { if (seg > 2 || ch === 0) jump(ch, 0); else jump(ch - 1, 0); });
$('nextCh').addEventListener('click', () => { if (ch + 1 < book.chapters.length) jump(ch + 1, 0); });
$('chapter').addEventListener('change', (e) => jump(Number(e.target.value), 0));

if ('mediaSession' in navigator) {
  const ms = navigator.mediaSession;
  const h = (a, f) => { try { ms.setActionHandler(a, f); } catch (e) {} };
  h('play', play); h('pause', pause);
  h('previoustrack', () => $('back').click()); h('nexttrack', () => $('fwd').click());
  h('seekbackward', () => $('back').click()); h('seekforward', () => $('fwd').click());
}

// Settings
$('speed').value = String(settings.speed); $('voice').value = settings.voice; $('engine').value = settings.engine; $('quality').value = settings.quality;
$('speed').addEventListener('change', (e) => { settings.speed = Number(e.target.value); saveSettings(); audio.playbackRate = settings.speed; if (book) renderNow(); });
$('voice').addEventListener('change', (e) => { settings.voice = e.target.value; saveSettings(); if (book) jump(ch, seg); });
// Choosing an engine or quality by hand gives every option another try, then reloads to apply it.
const applyEngine = (key) => (e) => { settings[key] = e.target.value; saveSettings(); localStorage.removeItem('pr-avoid'); localStorage.removeItem('pr-try'); savePos(); setTimeout(() => location.reload(), 500); };
$('engine').addEventListener('change', applyEngine('engine'));
$('quality').addEventListener('change', applyEngine('quality'));

// ---------- downloads ----------
let exporting = false, exportStop = false;
const exported = [];
function offer(blob, name) {
  const url = URL.createObjectURL(blob); exported.push(url);
  const row = document.createElement('div'); row.className = 'row';
  const a = document.createElement('a'); a.className = 'btn'; a.href = url; a.download = name; a.textContent = 'Save ' + name; a.style.flex = '1';
  row.append(a);
  const file = new File([blob], name, { type: 'audio/mpeg' });
  if (isIOS && navigator.canShare && navigator.canShare({ files: [file] })) {
    const s = document.createElement('button'); s.className = 'btn'; s.textContent = 'Share';
    s.addEventListener('click', async () => { try { await navigator.share({ files: [file] }); } catch (e) {} });
    row.append(s);
  }
  $('files').append(row);
  if (!isIOS) a.click(); // computers download straight away; on iPhone tap Save or Share
}
async function exportChapters(list) {
  if (exporting || !book) return;
  exporting = true; exportStop = false;
  $('exportOne').disabled = $('exportAll').disabled = true; $('exportStop').hidden = false; $('exportProg').hidden = false;
  keepAwake(true); startWorker();
  const b = book, voice = settings.voice;
  const work = list.map((c) => ({ c, segs: segments(b.chapters[c].text) }));
  const totalChars = work.reduce((s, w) => s + w.segs.join(' ').length, 0);
  let doneChars = 0;
  try {
    for (const w of work) {
      if (exportStop || book !== b) break;
      let enc = null, parts = [], sr = 24000;
      const ids = [];
      for (let i = 0; i < w.segs.length; i++) {
        if (exportStop || book !== b) break;
        setText('exStage', `Chapter ${w.c + 1} of ${b.chapters.length}: part ${i + 1} of ${w.segs.length}`);
        // Low priority, so listening at the same time stays smooth.
        const g = gen(w.segs[i], voice, 'low'); ids.push(g.id);
        const r = await g.promise;
        sr = r.sr;
        if (!enc) enc = new lamejs.Mp3Encoder(1, sr, 64);
        const gap = Math.round(sr * 0.18);
        const pcm = new Int16Array(r.pcm.length + gap);
        for (let j = 0; j < r.pcm.length; j++) pcm[j] = Math.max(-1, Math.min(1, r.pcm[j])) * 32767;
        for (let j = 0; j < pcm.length; j += 1152 * 20) { const d = enc.encodeBuffer(pcm.subarray(j, j + 1152 * 20)); if (d.length) parts.push(new Uint8Array(d)); }
        doneChars += w.segs[i].length + 1;
        $('exFill').style.width = (doneChars / totalChars) * 100 + '%';
        const sp = rtf(); setText('exEta', sp ? `about ${fmtDuration(estimateSeconds(' '.repeat(totalChars - doneChars)) / sp)} to go` : '');
      }
      if (exportStop || book !== b) { cancel(ids); break; }
      if (enc) { const d = enc.flush(); if (d.length) parts.push(new Uint8Array(d)); }
      const num = String(w.c + 1).padStart(String(b.chapters.length).length, '0');
      offer(new Blob(parts, { type: 'audio/mpeg' }), safeName(`${b.title} - ${num} ${b.chapters[w.c].title}`) + '.mp3');
    }
    setText('exStage', exportStop ? 'Stopped.' : (list.length > 1 ? 'All chapters are ready.' : 'Chapter ready.')); setText('exEta', '');
  } catch (e) {
    if (!(e && e.message === 'cancelled')) showErr('readErr', 'Couldn’t finish the audio file: ' + (e && e.message ? e.message : String(e)));
  } finally {
    exporting = false; $('exportOne').disabled = $('exportAll').disabled = false; $('exportStop').hidden = true; keepAwake(false);
  }
}
$('exportOne').addEventListener('click', () => exportChapters([ch]));
$('exportAll').addEventListener('click', () => exportChapters(book.chapters.map((_, i) => i)));
$('exportStop').addEventListener('click', () => { exportStop = true; setText('exStage', 'Stopping after this part…'); });

// ---------- start ----------
renderShelf().then(async () => {
  const id = location.hash.slice(1);
  if (id && (await getOne('books', id))) openBook(id);
});

// Offline cache plus cross-origin isolation, which lets the CPU engine use several cores.
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').then(() => {
    if (!self.crossOriginIsolated && !sessionStorage.getItem('pr-coi')) {
      const reload = () => { sessionStorage.setItem('pr-coi', '1'); if (!book || state !== 'playing') location.reload(); };
      if (navigator.serviceWorker.controller) reload();
      else navigator.serviceWorker.addEventListener('controllerchange', reload, { once: true });
    }
  }).catch(() => {});
}

// Pocket Reader text tools: clean text for speech, find chapters, cut chapters into short pieces
// the voice model can read in one go. Pure functions, no browser APIs, so they can be tested in Node.

const HEADING = /^\s*(?:#{1,3}\s+\S.*|(?:chapter|part|book|prologue|epilogue|introduction|preface|foreword|afterword|conclusion|appendix|interlude)\b[^\n]{0,70})\s*$/i;

// Tidy text for listening: drop footnote marks, links and page furniture; keep paragraph breaks.
export function cleanText(s) {
  return String(s || '')
    .replace(/\r\n?/g, '\n')
    .replace(/­/g, '')                       // soft hyphens
    .replace(/[​‌‍﻿]/g, '')   // zero-width characters
    .replace(/\s*\(?(?:https?:\/\/|www\.)\S+\)?/g, '') // links read badly aloud
    .replace(/\[\d{1,3}\]|\[[a-z]\]/g, '')          // footnote marks like [12]
    .replace(/(\w)-\n(\w)/g, '$1$2')                 // words split across lines
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// Join hard-wrapped lines (PDF or plain text) into paragraphs. A line ends a paragraph when it ends
// a sentence and is noticeably short, or when a blank line follows.
export function unwrap(s) {
  const out = [];
  for (const block of String(s).split(/\n\s*\n/)) {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
    if (!lines.length) continue;
    const width = Math.max(...lines.map((l) => l.length));
    let para = '';
    for (const l of lines) {
      if (HEADING.test(l) && l.length < 80) { if (para) out.push(para); out.push(l); para = ''; continue; }
      para = para ? para + ' ' + l : l;
      if (/[.!?:"”’)]$/.test(l) && l.length < width * 0.7) { out.push(para); para = ''; }
    }
    if (para) out.push(para);
  }
  return out.join('\n\n');
}

export function wordCount(s) { return (String(s).match(/\S+/g) || []).length; }

// Split one long text into chapters by its headings, or into even parts when it has none.
export function splitChapters(text, fallbackTitle = 'Part') {
  const t = cleanText(text);
  const paras = t.split(/\n\s*\n/);
  const starts = [];
  paras.forEach((p, i) => { if (p.length < 90 && !p.includes('\n') && HEADING.test(p)) starts.push(i); });
  let chapters = [];
  if (starts.length >= 2) {
    if (starts[0] > 0) chapters.push({ title: 'Opening', text: paras.slice(0, starts[0]).join('\n\n') });
    starts.forEach((s, k) => {
      const end = k + 1 < starts.length ? starts[k + 1] : paras.length;
      chapters.push({ title: paras[s].replace(/^#+\s*/, '').trim(), text: paras.slice(s, end).join('\n\n') });
    });
    chapters = chapters.filter((c) => wordCount(c.text) > 3);
  }
  if (chapters.length < 2) chapters = evenParts(paras, fallbackTitle);
  return chapters;
}

// About 25 minutes of listening per part.
export function evenParts(paras, label = 'Part', words = 3500) {
  const parts = []; let cur = [], n = 0;
  for (const p of paras) {
    cur.push(p); n += wordCount(p);
    if (n >= words) { parts.push(cur); cur = []; n = 0; }
  }
  if (cur.length) {
    if (parts.length && n < words * 0.3) parts[parts.length - 1].push(...cur); else parts.push(cur);
  }
  if (parts.length === 1) return [{ title: label === 'Part' ? 'Whole text' : label, text: parts[0].join('\n\n') }];
  return parts.map((p, i) => ({ title: `${label} ${i + 1}`, text: p.join('\n\n') }));
}

const ABBR = /\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|Mt|vs|etc|e\.g|i\.e|No|Vol|pp|Fig|Inc|Ltd|Co|Corp|Gen|Gov|Sen|Rep|Rev|Capt|Lt|Col|Sgt|U\.S|a\.m|p\.m)\.$/i;

// Sentences of one paragraph. Abbreviations and initials (Mr., U.S., e.g.) don't end a sentence.
export function sentences(p) {
  const parts = p.match(/[^.!?\u2026]+(?:[.!?\u2026]+["'\u201d\u2019)\]]*|$)\s*/g) || [p];
  const out = [];
  for (const raw of parts) {
    if (!raw.trim()) { if (out.length) out[out.length - 1] += raw; continue; }
    const prev = out.length ? out[out.length - 1].trimEnd() : '';
    const tight = out.length && !/\s$/.test(out[out.length - 1]);
    if (out.length && (tight || ABBR.test(prev) || /^\s*[a-z0-9,;]/.test(raw) || /\b[A-Z]\.$/.test(prev))) out[out.length - 1] += raw;
    else out.push(raw);
  }
  return out.map((s) => s.trim()).filter(Boolean);
}

// Cut a long sentence at commas, semicolons or dashes, then at spaces, so no piece passes max.
function breakLong(s, max) {
  if (s.length <= max) return [s];
  const out = []; let rest = s;
  while (rest.length > max) {
    const win = rest.slice(0, max);
    let cut = Math.max(win.lastIndexOf(', '), win.lastIndexOf('; '), win.lastIndexOf(': '), win.lastIndexOf(' — '), win.lastIndexOf(' - '));
    if (cut < max * 0.4) cut = win.lastIndexOf(' ');
    if (cut < 1) cut = max;
    out.push(rest.slice(0, cut + 1).trim());
    rest = rest.slice(cut + 1).trim();
  }
  if (rest) out.push(rest);
  return out;
}

// Pieces for the voice: whole sentences grouped up to `target` characters, never over `max`,
// never across a paragraph break (so headings get their own pause).
export function segments(chapterText, target = 220, max = 320) {
  const out = [];
  for (const para of cleanText(chapterText).split(/\n\s*\n/)) {
    const p = para.replace(/\n/g, ' ').replace(/^#{1,6}\s+/, '').replace(/(^|\s)[*_]{1,3}|[*_]{1,3}(?=\s|[.,;:!?]|$)/g, '$1').replace(/\s{2,}/g, ' ').trim(); if (!p) continue;
    let cur = '';
    for (const s of sentences(p).flatMap((x) => breakLong(x, max))) {
      if (cur && cur.length + 1 + s.length > target) { out.push(cur); cur = s; }
      else cur = cur ? cur + ' ' + s : s;
    }
    if (cur) out.push(cur);
  }
  return out.filter((s) => /[\p{L}\p{N}]/u.test(s));
}

// Kokoro speaks about 15 characters a second at normal speed.
export function estimateSeconds(text) { return String(text).length / 15; }

export function fmtDuration(sec) {
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  if (h) return `${h} h ${m} min`;
  if (m) return `${m} min`;
  return `${s} s`;
}

// Lines repeated at the top or bottom of many PDF pages (running heads, page numbers).
export function stripPageFurniture(pages) {
  const count = new Map();
  const edges = (lines) => [lines[0], lines[lines.length - 1]].filter(Boolean);
  const key = (l) => l.replace(/\d+/g, '#').trim().toLowerCase();
  const split = pages.map((p) => p.split('\n').map((l) => l.trim()).filter(Boolean));
  for (const lines of split) for (const k of new Set(edges(lines).map(key))) count.set(k, (count.get(k) || 0) + 1);
  const limit = Math.max(3, pages.length * 0.3);
  return split.map((lines) => {
    const e = new Set(edges(lines));
    return lines.filter((l) => !(/^[\divxlc\s.\-–]+$/i.test(l) && l.length < 12) && !(e.has(l) && l.length < 70 && (count.get(key(l)) || 0) >= limit)).join('\n');
  });
}

export function safeName(s) { return String(s).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Audio'; }

// Pocket Reader document readers: PDF (pdf.js), EPUB (JSZip), text, Markdown and HTML.
// Each returns { title, chapters: [{ title, text }] }. Everything runs on this device.
import { cleanText, unwrap, splitChapters, evenParts, stripPageFurniture, wordCount } from './text.js';

const baseName = (name) => String(name || 'Untitled').replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim() || 'Untitled';

export async function readDocument(file) {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (ext === 'pdf' || file.type === 'application/pdf') return readPdf(file);
  if (ext === 'epub' || file.type === 'application/epub+zip') return readEpub(file);
  if (ext === 'html' || ext === 'htm' || file.type === 'text/html') return fromText(htmlToText(await file.text()), baseName(file.name));
  if (['txt', 'md', 'markdown', 'text', ''].includes(ext) || file.type.startsWith('text/')) return fromText(await file.text(), baseName(file.name));
  throw new Error('This file type isn’t supported yet. Use PDF, EPUB, TXT, Markdown or HTML.');
}

export function fromText(text, title = 'Pasted text') {
  const t = cleanText(text);
  // Plain text is often hard-wrapped at ~70 characters; join those lines back into paragraphs.
  const lines = t.split('\n').filter((l) => l.trim());
  const wrapped = lines.length > 20 && lines.filter((l) => l.length > 50 && l.length < 90).length > lines.length * 0.5;
  const chapters = splitChapters(wrapped ? unwrap(t) : t);
  if (!chapters.length || !wordCount(t)) throw new Error('There’s no readable text in that.');
  return { title, chapters };
}

// ---------- HTML / XHTML ----------
const BLOCK = new Set(['P', 'DIV', 'SECTION', 'ARTICLE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'BLOCKQUOTE', 'PRE', 'TR', 'BR', 'HR', 'DD', 'DT', 'FIGCAPTION', 'TABLE', 'UL', 'OL', 'HEADER', 'FOOTER', 'ASIDE', 'NAV']);
const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'SVG', 'MATH', 'HEAD', 'TITLE', 'SUP', 'RT', 'RP']);

function nodeText(root) {
  let out = '';
  const walk = (n) => {
    if (n.nodeType === 3) { out += n.nodeValue; return; }
    if (n.nodeType !== 1) return;
    const tag = n.nodeName.toUpperCase().replace(/^.*:/, '');
    if (SKIP.has(tag)) return;
    if (tag === 'A' && /noteref|footnote/i.test((n.getAttribute('epub:type') || '') + ' ' + (n.getAttribute('role') || '') + ' ' + (n.getAttribute('class') || ''))) return;
    const block = BLOCK.has(tag);
    if (block) out += '\n\n';
    for (const c of n.childNodes) walk(c);
    if (block) out += '\n\n';
  };
  walk(root);
  return cleanText(out.replace(/[ \t]*\n[ \t]*(?!\n)/g, ' ').replace(/ ?\n\n ?/g, '\n\n'));
}

export function htmlToText(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return nodeText(doc.body || doc.documentElement);
}

// ---------- EPUB ----------
async function readEpub(file) {
  if (!self.JSZip) throw new Error('The EPUB reader didn’t load. Reload the page and try again.');
  const zip = await self.JSZip.loadAsync(await file.arrayBuffer());
  const xml = async (path) => {
    const f = zip.file(path) || zip.file(decodeURIComponent(path));
    if (!f) return null;
    const s = await f.async('string');
    return new DOMParser().parseFromString(s, 'application/xml');
  };
  const container = await xml('META-INF/container.xml');
  const opfPath = container?.querySelector('rootfile')?.getAttribute('full-path');
  if (!opfPath) throw new Error('This EPUB is missing its table of contents file.');
  const opf = await xml(opfPath);
  const dir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
  const resolve = (base, href) => {
    const parts = (base + href.split('#')[0]).split('/'); const out = [];
    for (const p of parts) { if (p === '..') out.pop(); else if (p !== '.' && p !== '') out.push(p); }
    return out.join('/');
  };
  const byTag = (doc, name) => Array.from(doc.getElementsByTagName('*')).filter((e) => e.localName === name);
  const title = (byTag(opf, 'title')[0]?.textContent || '').trim() || baseName(file.name);
  const manifest = new Map();
  for (const it of byTag(opf, 'item')) manifest.set(it.getAttribute('id'), { href: resolve(dir, it.getAttribute('href') || ''), props: it.getAttribute('properties') || '', type: it.getAttribute('media-type') || '' });

  // Chapter names from the EPUB 3 nav page or the EPUB 2 NCX, keyed by file.
  const labels = new Map();
  const nav = [...manifest.values()].find((m) => /\bnav\b/.test(m.props));
  if (nav) {
    const f = zip.file(nav.href);
    if (f) {
      const doc = new DOMParser().parseFromString(await f.async('string'), 'application/xhtml+xml');
      const navDir = nav.href.includes('/') ? nav.href.slice(0, nav.href.lastIndexOf('/') + 1) : '';
      for (const a of byTag(doc, 'a')) {
        const h = a.getAttribute('href'); const t = a.textContent.replace(/\s+/g, ' ').trim();
        if (h && t) { const k = resolve(navDir, h); if (!labels.has(k)) labels.set(k, t); }
      }
    }
  }
  if (!labels.size) {
    const ncx = [...manifest.values()].find((m) => m.type === 'application/x-dtbncx+xml');
    const doc = ncx && (await xml(ncx.href));
    if (doc) {
      const ncxDir = ncx.href.includes('/') ? ncx.href.slice(0, ncx.href.lastIndexOf('/') + 1) : '';
      for (const p of byTag(doc, 'navPoint')) {
        const t = byTag(p, 'text')[0]?.textContent.replace(/\s+/g, ' ').trim();
        const src = byTag(p, 'content')[0]?.getAttribute('src');
        if (t && src) { const k = resolve(ncxDir, src); if (!labels.has(k)) labels.set(k, t); }
      }
    }
  }

  const chapters = [];
  for (const ref of byTag(opf, 'itemref')) {
    if (ref.getAttribute('linear') === 'no') continue;
    const m = manifest.get(ref.getAttribute('idref'));
    if (!m || !/html|xml/.test(m.type)) continue;
    const f = zip.file(m.href); if (!f) continue;
    const src = await f.async('string');
    let doc = new DOMParser().parseFromString(src, 'application/xhtml+xml');
    if (doc.getElementsByTagName('parsererror').length) doc = new DOMParser().parseFromString(src, 'text/html');
    const body = doc.body || byTag(doc, 'body')[0] || doc.documentElement;
    const text = nodeText(body);
    if (wordCount(text) < 25) continue; // covers, blank pages, image-only pages
    const heading = byTag(body, 'h1')[0] || byTag(body, 'h2')[0];
    const name = labels.get(m.href) || (heading && heading.textContent.replace(/\s+/g, ' ').trim().slice(0, 80)) || `Section ${chapters.length + 1}`;
    chapters.push({ title: name, text });
  }
  if (!chapters.length) throw new Error('No readable text found in this EPUB. It may be image-only or protected (DRM).');
  // Very long single files (some EPUBs put the whole book in one) get split by their headings.
  const out = [];
  for (const c of chapters) {
    if (wordCount(c.text) > 12000) out.push(...splitChapters(c.text, c.title));
    else out.push(c);
  }
  return { title, chapters: out };
}

// ---------- PDF ----------
let pdfjs = null;
async function loadPdfjs() {
  if (pdfjs) return pdfjs;
  pdfjs = await import('./vendor/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.min.mjs', import.meta.url).href;
  return pdfjs;
}

async function readPdf(file, onProgress) {
  const lib = await loadPdfjs();
  const pdf = await lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false }).promise;
  let title = baseName(file.name);
  try { const meta = await pdf.getMetadata(); const t = meta?.info?.Title; if (t && t.trim().length > 2 && !/untitled|microsoft word/i.test(t)) title = t.trim(); } catch (e) {}

  const pages = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const tc = await page.getTextContent();
    let s = '', lastY = null;
    for (const it of tc.items) {
      if (!('str' in it)) continue;
      const y = it.transform ? it.transform[5] : null;
      if (lastY !== null && y !== null && Math.abs(y - lastY) > 2 && !s.endsWith('\n')) s += '\n';
      s += it.str;
      if (it.hasEOL) s += '\n';
      lastY = y;
    }
    pages.push(s);
    page.cleanup();
    if (onProgress) onProgress(i / pdf.numPages);
  }
  const cleanPages = stripPageFurniture(pages);
  if (wordCount(cleanPages.join(' ')) < 20) throw new Error('This PDF has no text layer (it’s probably a scan), so there’s nothing to read aloud.');

  // Chapters from the PDF's own bookmarks, when it has them.
  let chapters = [];
  try {
    const outline = await pdf.getOutline();
    if (outline && outline.length >= 2) {
      const marks = [];
      for (const o of outline) {
        let dest = o.dest;
        if (typeof dest === 'string') dest = await pdf.getDestination(dest);
        if (!Array.isArray(dest)) continue;
        const idx = typeof dest[0] === 'number' ? dest[0] : await pdf.getPageIndex(dest[0]);
        marks.push({ title: o.title.replace(/\s+/g, ' ').trim(), page: idx });
      }
      marks.sort((a, b) => a.page - b.page);
      const uniq = marks.filter((m, i) => i === 0 || m.page > marks[i - 1].page);
      if (uniq.length >= 2) {
        if (uniq[0].page > 0) uniq.unshift({ title: 'Opening', page: 0 });
        chapters = uniq.map((m, i) => ({ title: m.title, text: unwrap(cleanText(cleanPages.slice(m.page, i + 1 < uniq.length ? uniq[i + 1].page : cleanPages.length).join('\n\n'))) }))
          .filter((c) => wordCount(c.text) >= 25);
      }
    }
  } catch (e) { chapters = []; }
  if (chapters.length < 2) chapters = splitChapters(unwrap(cleanText(cleanPages.join('\n\n'))));
  const out = [];
  for (const c of chapters) { if (wordCount(c.text) > 12000) out.push(...evenParts(c.text.split(/\n\s*\n/), c.title)); else out.push(c); }
  return { title, chapters: out };
}

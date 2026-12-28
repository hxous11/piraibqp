// Page images for piraibqp's own PDF reader: a page of a built paper, drawn by MuPDF at the width the
// page shows it. Recently drawn pages are kept in memory, so scrolling back and forth costs nothing.
import fs from "node:fs";
import * as mupdf from "mupdf";

const MAX_DOCS = 4;
const MAX_IMAGES = 120;
const docs = new Map(); // file -> {mtime, doc, sizes}
const images = new Map(); // key -> png bytes (Map order = least recently used first)

function open(file) {
  const mtime = fs.statSync(file).mtimeMs;
  const hit = docs.get(file);
  if (hit && hit.mtime === mtime) {
    docs.delete(file);
    docs.set(file, hit);
    return hit;
  }
  const doc = mupdf.Document.openDocument(fs.readFileSync(file), "application/pdf");
  const sizes = [];
  for (let i = 0; i < doc.countPages(); i++) {
    const [x0, y0, x1, y1] = doc.loadPage(i).getBounds();
    sizes.push({ w: Math.round(x1 - x0), h: Math.round(y1 - y0) });
  }
  const d = { mtime, doc, sizes };
  docs.set(file, d);
  while (docs.size > MAX_DOCS) docs.delete(docs.keys().next().value);
  return d;
}

/** {v: version of the file (changes when it is rebuilt), pages: [{w, h}] in points}. */
export function outline(file) {
  const d = open(file);
  return { v: Math.round(d.mtime).toString(36), pages: d.sizes };
}

/** PNG of page n (0-based) drawn `width` pixels wide (rounded to steps of 200, 400..2400). */
export function pageImage(file, n, width) {
  const d = open(file);
  if (!Number.isInteger(n) || n < 0 || n >= d.sizes.length) return null;
  const w = Math.min(2400, Math.max(400, Math.round((Number(width) || 1200) / 200) * 200));
  const key = `${file}|${d.mtime}|${n}|${w}`;
  if (images.has(key)) {
    const png = images.get(key);
    images.delete(key);
    images.set(key, png);
    return png;
  }
  const s = w / d.sizes[n].w;
  const pix = d.doc.loadPage(n).toPixmap(mupdf.Matrix.scale(s, s), mupdf.ColorSpace.DeviceRGB, false, true);
  const png = Buffer.from(pix.asPNG());
  images.set(key, png);
  while (images.size > MAX_IMAGES) images.delete(images.keys().next().value);
  return png;
}

/**
 * One question as a single PNG: its regions [{file, page, y0, y1}], cut from their pages and put under each other,
 * `width` pixels wide (at most MAX_TALL high: enough to recognise it).
 */
const MAX_TALL = 2600;
export function questionImage(id, regions, width) {
  const w = Math.min(1600, Math.max(400, Math.round((Number(width) || 800) / 200) * 200));
  const key = `q|${id}|${w}`;
  if (images.has(key)) return images.get(key);
  const EDGE = 24; // the source page's outer margin (points)
  const parts = [];
  let y = 0;
  for (const r of regions) {
    const d = open(r.file);
    const s = w / (d.sizes[r.page].w - 2 * EDGE);
    const h = Math.round((r.y1 - r.y0) * s);
    if (y + h > MAX_TALL && parts.length) break;
    parts.push({ d, r, s, y, h: Math.min(h, MAX_TALL) });
    y += h + 8;
  }
  if (!parts.length) return null;
  const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, w, Math.min(y, MAX_TALL)], false);
  pix.clear(255);
  for (const p of parts) {
    const m = [p.s, 0, 0, p.s, -EDGE * p.s, p.y - p.r.y0 * p.s];
    const dev = new mupdf.DrawDevice(mupdf.Matrix.identity, pix);
    const box = new mupdf.Path();
    box.rect(0, p.y, w, p.y + p.h);
    dev.clipPath(box, false, mupdf.Matrix.identity);
    p.d.doc.loadPage(p.r.page).run(dev, m);
    dev.popClip();
    dev.close();
  }
  const png = Buffer.from(pix.asPNG());
  images.set(key, png);
  while (images.size > MAX_IMAGES) images.delete(images.keys().next().value);
  return png;
}

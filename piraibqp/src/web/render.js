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

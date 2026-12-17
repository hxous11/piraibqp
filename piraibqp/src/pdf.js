// Thin layer over MuPDF (WASM): page geometry, text blocks/lines and drawing extents,
// all in top-left-origin points like PyMuPDF.
import * as mupdf from "mupdf";

mupdf.setLog?.({ warning() {}, error() {} }); // font/ActualText chatter from real-world PDFs

export function openPdf(bytes) {
  return mupdf.Document.openDocument(bytes, "application/pdf");
}

export class Pages {
  constructor(doc) {
    this.doc = doc;
    this.n = doc.countPages();
    this._cache = new Map();
  }

  /** {w, h, blocks:[{x0,y0,x1,y1,text,img,lines:[{x0,y0,x1,y1,text,size,bold}]}]} */
  get(i) {
    if (this._cache.has(i)) return this._cache.get(i);
    const page = this.doc.loadPage(i);
    const [bx0, by0, bx1, by1] = page.getBounds();
    const st = JSON.parse(page.toStructuredText("preserve-images").asJSON());
    const blocks = [];
    for (const b of st.blocks) {
      const box = { x0: b.bbox.x, y0: b.bbox.y, x1: b.bbox.x + b.bbox.w, y1: b.bbox.y + b.bbox.h };
      if (b.type === "image") {
        blocks.push({ ...box, text: "", img: true, lines: [] });
        continue;
      }
      const lines = (b.lines || []).map((l) => ({
        x0: l.bbox.x, y0: l.bbox.y, x1: l.bbox.x + l.bbox.w, y1: l.bbox.y + l.bbox.h,
        text: l.text || "", size: l.font?.size || 0, bold: l.font?.weight === "bold" || /bold/i.test(l.font?.name || ""),
      }));
      blocks.push({ ...box, text: lines.map((l) => l.text.trim()).join("\n").trim(), img: false, lines });
    }
    const info = { w: bx1 - bx0, h: by1 - by0, blocks, page };
    this._cache.set(i, info);
    return info;
  }

  /** Lowest y of vector drawings / images between top and limit (diagrams with no text under them). */
  drawingBottom(i, top, limit) {
    const info = this.rectsOf(i);
    let best = 0;
    for (const [x0, y0, x1, y1] of info.rects)
      // skip the page-edge hatching some papers have in the margins (it runs off the page)
      if (y0 >= top - 1 && y1 <= limit && y1 - y0 < 0.7 * info.h && x1 - x0 > 2 && x0 > 8 && x1 < info.w - 8) best = Math.max(best, y1);
    return best;
  }

  /** Answer lines between y0 and y1: long flat drawn rules (dotted or solid) at least half the page wide. */
  answerLines(i, y0, y1) {
    const info = this.rectsOf(i);
    const ys = new Set();
    for (const [a, b, c, d] of info.rects) if (b >= y0 - 1 && d <= y1 + 1 && d - b < 3 && c - a > 0.5 * info.w) ys.add(Math.round(b));
    // lines typed as dots: ". . . . . . ." / "............"
    for (const b of info.blocks)
      for (const l of b.lines) if (l.y0 >= y0 - 1 && l.y1 <= y1 + 1 && /^[.\s…]{30,}$/.test(l.text) && (l.text.match(/[.…]/g) || []).length >= 25) ys.add(Math.round(l.y0));
    return ys.size;
  }

  rectsOf(i) {
    const info = this.get(i);
    if (!info.rects) {
      const rects = [];
      const add = (b) => b && rects.push(b);
      const dev = new mupdf.Device({
        fillPath: (p, _e, ctm) => add(p.getBounds(null, ctm)),
        strokePath: (p, s, ctm) => add(p.getBounds(s, ctm)),
        fillImage: (_img, m) => {
          const xs = [m[4], m[0] + m[4], m[2] + m[4], m[0] + m[2] + m[4]];
          const ys = [m[5], m[1] + m[5], m[3] + m[5], m[1] + m[3] + m[5]];
          add([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]);
        },
      });
      try {
        info.page.run(dev, mupdf.Matrix.identity);
      } catch {}
      dev.close();
      info.rects = rects;
    }
    return info;
  }

  /**
   * Where something is printed between y0 and y1: [[top, bottom], ...] from top to bottom, from text lines,
   * images and drawings (not the page-edge hatching some papers have in the margins), merged when they touch.
   */
  bands(i, y0, y1) {
    const info = this.rectsOf(i);
    const spans = [];
    for (const b of info.blocks)
      for (const l of b.lines) if (l.y1 > y0 && l.y0 < y1 && l.text.trim()) spans.push([Math.max(y0, l.y0), Math.min(y1, l.y1)]);
    for (const b of info.blocks) if (b.img && b.y1 > y0 && b.y0 < y1) spans.push([Math.max(y0, b.y0), Math.min(y1, b.y1)]);
    for (const [x0, a, x1, d] of info.rects)
      if (d > y0 && a < y1 && x1 - x0 > 2 && x0 > 8 && x1 < info.w - 8 && d - a < 0.9 * info.h) spans.push([Math.max(y0, a), Math.min(y1, d)]);
    spans.sort((p, q) => p[0] - q[0]);
    const out = [];
    for (const [a, d] of spans) {
      const last = out.at(-1);
      if (last && a <= last[1] + 0.5) last[1] = Math.max(last[1], d);
      else out.push([a, d]);
    }
    return out;
  }

  /** Text of the lines whose middle lies in [y0, y1]. */
  textIn(i, y0, y1) {
    const out = [];
    for (const b of this.get(i).blocks)
      for (const l of b.lines) {
        const mid = (l.y0 + l.y1) / 2;
        if (mid >= y0 && mid <= y1) out.push(l.text);
      }
    return out.join("\n");
  }
}

// Cut a markscheme into per-question answer regions (verbatim crops).
// Written papers: tables headed "Question | Answers | Notes | Total", rows labelled "1. a ii".
// Multiple-choice papers: a grid of "N. A" pairs; each pair becomes a small cell crop.
import { findQuestions, FOOTER_Y, SECTION, START } from "./paper.js";

const HEADER_ROW = /^\s*Question\b[\s\S]*\bAnswers?\b/i;
const ROW_X_MAX = 80;
const NUMBER = /^(\d{1,3})\.$/;

function findCells(pages) {
  const cells = {};
  for (let p = 0; p < pages.n; p++) {
    const { w, blocks } = pages.get(p);
    const lines = blocks.flatMap((b) => b.lines).map((l) => ({ ...l, t: l.text.trim() }));
    lines.forEach((l, i) => {
      const m = l.t.match(NUMBER);
      if (!m || l.x0 > w - 40 || cells[m[1]]) return;
      const nxt = lines
        .filter((o, j) => j !== i && Math.abs(o.y0 - l.y0) < 3 && o.x0 > l.x1 - 1 && o.x0 < l.x1 + 60 && o.t.length >= 1 && o.t.length <= 2)
        .sort((a, b) => a.x0 - b.x0)[0];
      if (nxt) cells[m[1]] = { page: p, x0: l.x0 - 3, y0: Math.min(l.y0, nxt.y0) - 3, x1: nxt.x1 + 3, y1: Math.max(l.y1, nxt.y1) + 3 };
    });
  }
  return Object.keys(cells).length >= 5 ? cells : {};
}

export function findAnswers(pages) {
  const ms = { rows: {}, header: null, cells: {} };
  let current = null;
  for (let p = 0; p < pages.n; p++) {
    const { h, blocks } = pages.get(p);
    const hdr = blocks.find((b) => !b.img && HEADER_ROW.test(b.text) && b.text.length < 80);
    if (!hdr) continue;
    if (!ms.header) ms.header = { page: p, y0: hdr.y0 - 2, y1: hdr.y1 + 3 };
    const limit = Math.min(h > 700 ? FOOTER_Y : h - 30, h - 25);
    const body = blocks.filter((b) => b.y0 >= hdr.y1 && b.y0 < limit && (b.text || b.img));
    const rows = [];
    for (const b of [...body].sort((a, c) => a.y0 - c.y0)) {
      const m = b.text.match(START);
      if (!b.img && m && b.x0 < ROW_X_MAX) rows.push([b.y0, m[1]]);
      else if (!b.img && SECTION.test(b.text) && b.text.length < 60) rows.push([b.y0, null]);
    }
    if (!rows.length) continue;
    const bottomAll = Math.min(limit, Math.max(...body.map((b) => b.y1), pages.drawingBottom(p, hdr.y1, limit)) + 4);
    if (current && rows[0][0] - hdr.y1 > 14) (ms.rows[current] ||= []).push({ page: p, y0: hdr.y1, y1: rows[0][0] - 2 });
    rows.forEach(([y, qn], i) => {
      const end = i + 1 < rows.length ? rows[i + 1][0] - 2 : bottomAll;
      if (qn === null) {
        current = null;
        return;
      }
      current = qn;
      const regs = (ms.rows[qn] ||= []);
      const prev = regs.at(-1);
      if (prev && prev.page === p && Math.abs(prev.y1 - (y - 2)) < 3) prev.y1 = end;
      else regs.push({ page: p, y0: y - 2, y1: end });
    });
  }
  if (ms.header) return ms;
  // no answer table: a multiple-choice grid, or a markscheme laid out like the paper
  // ("1." in the margin, "Question N continued." at the top of later pages), as in maths
  ms.cells = findCells(pages);
  const FRONT = /instructions to examiners|abbreviations|method of marking|implied marks|misread|follow through/i;
  let fromPage = 0;
  while (fromPage < pages.n && FRONT.test(pages.get(fromPage).blocks.map((b) => b.text).join(" "))) fromPage++;
  for (let p = 0; p < Math.min(pages.n, 8); p++) if (FRONT.test(pages.get(p).blocks.map((b) => b.text).join(" "))) fromPage = Math.max(fromPage, p + 1);
  let qs = findQuestions(pages, { fromPage });
  const pagesWithStart = (l) => new Set(l.map((q) => q.regions[0].page)).size;
  const byLine = Object.keys(ms.cells).length >= 20 ? [] : findQuestions(pages, { byLine: true });
  if (pagesWithStart(byLine) >= 2 && pagesWithStart(byLine) > pagesWithStart(qs)) qs = byLine;
  if (qs.length >= 2 && !(Object.keys(ms.cells).length >= 20 && qs.length < 5)) {
    ms.cells = {};
    for (const q of qs) ms.rows[q.label] = q.regions;
  }
  return ms;
}

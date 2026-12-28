// Compose the practice paper: verbatim question crops (vector copies of the source pages, clipped),
// optional ruled writing space, then the matching markscheme crops as the answer key.
import fs from "node:fs";
import path from "node:path";
import { clip, endPath, PDFDocument, PDFString, popGraphicsState, pushGraphicsState, rectangle, rgb, StandardFonts } from "pdf-lib";

const PORTRAIT = [595.28, 841.89];
const LANDSCAPE = [841.89, 595.28];
const M = 36;
const CAP_H = 12;
const KEEP = 260; // questions up to this tall (points) are not split over two pages
const LINK = rgb(0.1, 0.3, 0.75);
const GRAY = rgb(0.45, 0.45, 0.45);

/** pdf-lib's standard fonts only speak WinAnsi. */
const ansi = (s) => String(s).replace(/[–—]/g, "-").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[^\x20-\x7e·•é]/g, "");

class Sources {
  constructor() {
    this.docs = new Map();
    this.forms = new Map(); // output document -> embedded source pages
  }
  async embedded(out, file, page, sp, box) {
    const k = `${file}#${page}`;
    if (!this.forms.has(out)) this.forms.set(out, new Map());
    const m = this.forms.get(out);
    if (!m.has(k)) m.set(k, await out.embedPage(sp, { left: box.x, bottom: box.y, right: box.x + box.width, top: box.y + box.height }));
    return m.get(k);
  }
  async get(file) {
    if (!this.docs.has(file)) this.docs.set(file, await PDFDocument.load(fs.readFileSync(file), { ignoreEncryption: true, updateMetadata: false }));
    return this.docs.get(file);
  }
}

class Flow {
  constructor(out, size, src, fonts, onNewPage) {
    Object.assign(this, { out, size, src, fonts, onNewPage, page: null, y: 0 });
  }
  get bottom() {
    return this.size[1] - M - 8;
  }
  newPage() {
    this.page = this.out.addPage(this.size);
    this.y = M + 4;
    this.onNewPage?.(this);
  }
  ensure(need) {
    if (!this.page || this.y + need > this.bottom) this.newPage();
  }
  text(str, x, y, size, bold = false, color = rgb(0, 0, 0)) {
    this.page.drawText(ansi(str), { x, y: this.size[1] - y, size, font: bold ? this.fonts.bold : this.fonts.regular, color });
  }
  caption(str) {
    this.text(str, M, this.y + 9, 8, false, GRAY);
    this.y += CAP_H;
  }
  async geometry(r) {
    const doc = await this.src.get(r.file);
    const sp = doc.getPage(r.page);
    const box = sp.getCropBox();
    const pad = box.width < 700 ? 26 : 18;
    const x0 = r.cell ? r.x0 : pad;
    const x1 = r.cell ? r.x1 : box.width - pad;
    let scale = Math.min((this.size[0] - 2 * M) / (x1 - x0), r.cell ? 1.15 : 1.25);
    return { doc, sp, box, x0, x1, scale, h: (r.y1 - r.y0) * scale };
  }
  async heightOf(r) {
    return Math.min((await this.geometry(r)).h, this.bottom - (M + 4));
  }
  /** Space left on this page, shrinking a region by up to 15% to keep it on the page. */
  fitsShrunk(h) {
    const left = this.bottom - this.y;
    return this.page && h > left && left >= 0.85 * h;
  }
  async stamp(r, x = M) {
    const g = await this.geometry(r);
    let { scale, h } = g;
    const avail = this.fitsShrunk(h) ? this.bottom - this.y : this.bottom - (M + 4);
    if (h > avail) {
      scale *= avail / h;
      h = avail;
    }
    // each source page is embedded once and drawn clipped, so a page cut into several questions
    // is not copied into the output several times
    const emb = await this.src.embedded(this.out, r.file, r.page, g.sp, g.box);
    const H = this.size[1];
    const w = (g.x1 - g.x0) * scale;
    this.page.pushOperators(pushGraphicsState(), rectangle(x, H - this.y - h, w, h), clip(), endPath());
    this.page.drawPage(emb, { x: x - g.x0 * scale, y: H - this.y - (g.box.height - r.y0) * scale, xScale: scale, yScale: scale });
    this.page.pushOperators(popGraphicsState());
    return h;
  }
  /**
   * Writing space like an exam booklet: a ruled box of dotted lines, split over pages when it is long.
   * lines: how many dotted lines (2 per mark).
   */
  writingBox(lines) {
    const PITCH = 22, TOP = 4, BOTTOM = 10;
    while (lines > 0) {
      let fit = Math.floor((this.bottom - this.y - TOP - BOTTOM) / PITCH);
      if (fit < Math.min(2, lines)) {
        this.newPage();
        continue;
      }
      const n = Math.min(fit, lines);
      const h = TOP + n * PITCH + BOTTOM;
      const top = this.size[1] - this.y;
      this.page.drawRectangle({ x: M, y: top - h, width: this.size[0] - 2 * M, height: h, borderColor: rgb(0.25, 0.25, 0.25), borderWidth: 0.8 });
      for (let i = 0; i < n; i++) {
        const yy = top - TOP - (i + 1) * PITCH + 4;
        this.page.drawLine({ start: { x: M + 30, y: yy }, end: { x: this.size[0] - M - 30, y: yy }, thickness: 1.1, color: rgb(0.1, 0.1, 0.1), dashArray: [0.01, 5.2], lineCap: 1 });
      }
      this.y += h + 6;
      lines -= n;
    }
  }
}

/** Largest size (down to min) at which the text fits; truncated with "..." if it still does not. */
function fit(font, str, size, min, width) {
  let s = ansi(str);
  while (size > min && font.widthOfTextAtSize(s, size) > width) size -= 1;
  while (s.length > 4 && font.widthOfTextAtSize(s, size) > width) s = `${s.slice(0, -4).trimEnd()}...`;
  return { s, size };
}

/** Dotted lines after a question: 2 per mark (3 marks if unknown), or the item's own count (a writing task);
 *  none for multiple choice, questions that already have answer lines, or when off. */
const spaceOn = (it, o) => o.space && o.space !== "none" && !it.mcq && !it.lined && !it.noSpace && !it.blank;
const linesFor = (it, o) => (spaceOn(it, o) ? it.lines || 2 * (it.marks || 3) : 0);
const marksText = (m) => (m ? `  ·  [${m} mark${m === 1 ? "" : "s"}]` : "");

/** Page 1 header: title, "30 marks · 60 min · …", topics, a name line, then a rule. Returns its height. */
function header(f, o) {
  const W = f.size[0];
  const head = fit(f.fonts.bold, o.title, 16, 11, W - 2 * M);
  f.text(head.s, M, f.y + 14, head.size, true);
  let y = f.y + 30;
  for (const line of (o.header || []).filter(Boolean)) {
    f.text(fit(f.fonts.regular, line, 9, 8, W - 2 * M).s, M, y, fit(f.fonts.regular, line, 9, 8, W - 2 * M).size, false, GRAY);
    y += 12;
  }
  y += 8;
  f.text("Name", M, y, 9, false, GRAY);
  f.page.drawLine({ start: { x: M + 30, y: f.size[1] - y - 2 }, end: { x: M + 250, y: f.size[1] - y - 2 }, thickness: 0.5, color: GRAY });
  y += 10;
  f.page.drawLine({ start: { x: M, y: f.size[1] - y }, end: { x: W - M, y: f.size[1] - y }, thickness: 0.6, color: GRAY });
  f.y = y + 8;
}

/** Last page: every paper used, with links to it and its markscheme on the site. */
function sourcesPage(out, o, fonts) {
  const flow = new Flow(out, PORTRAIT, null, fonts);
  flow.newPage();
  flow.text("Sources", M, flow.y + 14, 14, true);
  flow.text("Questions are copied unchanged from these papers. Blue text is a link.", M, flow.y + 30, 8.5, false, GRAY);
  flow.y += 44;
  const link = (str, x, y, url) => {
    const s = ansi(str);
    flow.text(s, x, y, 9, false, LINK);
    const w = fonts.regular.widthOfTextAtSize(s, 9);
    const H = flow.size[1];
    if (!/^https:\/\/[A-Za-z0-9.-]+\/documents\/[A-Za-z0-9._%-]+$/.test(url)) return w;
    const annot = out.context.obj({
      Type: "Annot", Subtype: "Link", Rect: [x, H - y - 3, x + w, H - y + 9], Border: [0, 0, 0],
      A: { Type: "Action", S: "URI", URI: PDFString.of(url) },
    });
    flow.page.node.addAnnot(out.context.register(annot));
    return w;
  };
  for (const s of o.sources) {
    flow.ensure(32);
    const qs = `Q${s.questions.join(", Q")}`;
    const qw = fonts.regular.widthOfTextAtSize(ansi(qs), 9);
    flow.text(fit(fonts.bold, `${s.title} · ${s.session}`, 9.5, 8, flow.size[0] - 2 * M - qw - 16).s, M, flow.y + 10, 9.5, true);
    flow.text(qs, flow.size[0] - M - qw, flow.y + 10, 9, false, GRAY);
    let x = M + 10;
    x += link("paper", x, flow.y + 23, s.paperUrl) + 14;
    if (s.textsUrl) x += link(s.textsLabel || "text booklet", x, flow.y + 23, s.textsUrl) + 14;
    if (s.msUrl) link("markscheme", x, flow.y + 23, s.msUrl);
    flow.y += 32;
  }
}

async function questions(out, items, o, src, fonts) {
  const flow = new Flow(out, PORTRAIT, src, fonts);
  if (o.cover !== false) {
    flow.newPage();
    header(flow, o);
  }
  for (const [n, it] of items.entries()) {
    if (!it.regions.length) continue;
    if (it.insert) {
      // a case study / source booklet: from a new page, not numbered, no writing space
      if (!flow.page || flow.y > M + 12) flow.newPage();
      flow.caption(it.label);
      for (const r of it.regions) {
        const h = await flow.heightOf(r);
        if (!flow.fitsShrunk(h)) flow.ensure(h);
        flow.y += (await flow.stamp(r)) + 4;
      }
      flow.y = flow.bottom + 1; // its questions start on the next page
      continue;
    }
    const cap = o.captions === false ? 0 : CAP_H;
    // a short question is kept whole (a new page if it does not fit); a long one starts where it is if its
    // first lines and their diagram fit, and carries on over the page between its pieces
    const hs = [];
    for (const r of it.regions) hs.push(await flow.heightOf(r));
    const whole = hs.reduce((a, b) => a + b + 4, 0);
    const need = whole <= KEEP ? whole : Math.max(hs[0], Math.min(whole, 120));
    if (!(flow.page && flow.bottom - flow.y - cap >= (whole <= KEEP ? need : 0.85 * need))) flow.ensure(cap + need);
    const at = o.where && (o.where.q[it.num ?? n + 1] = { p: out.getPageCount() - 1, y: Math.round(flow.y) });
    if (cap) flow.caption(`Q${it.num ?? n + 1}  ·  ${it.label}${marksText(it.marks)}`);
    // it.breaks: Map(region index -> marks) to put lines after each part instead of after the whole question
    const perPart = spaceOn(it, o) && it.breaks?.size > 1;
    for (const [ri, r] of it.regions.entries()) {
      const h = await flow.heightOf(r);
      if (!flow.fitsShrunk(h)) flow.ensure(h);
      flow.y += (await flow.stamp(r)) + 4;
      if (perPart && it.breaks.get(ri) > 0) flow.writingBox(2 * it.breaks.get(ri));
    }
    const lines = perPart ? 0 : linesFor(it, o);
    if (lines) flow.writingBox(lines);
    else if (it.blank && o.space && o.space !== "none") {
      // no marks given: plain empty space, then the next question (a new page if it would not fit)
      if (flow.y + it.blank > flow.bottom) flow.newPage();
      else flow.y += it.blank;
    }
    if (at) Object.assign(at, { p2: out.getPageCount() - 1, y2: Math.round(Math.min(flow.y, flow.bottom)) });
    flow.y += 6;
  }
}

async function answerKey(out, items, o, src, fonts) {
  const first = items.flatMap((i) => i.answer).find((r) => !r.cell);
  let size = PORTRAIT;
  if (first) {
    const b = (await src.get(first.file)).getPage(first.page).getCropBox();
    if (b.width > b.height) size = LANDSCAPE;
  }
  const state = { started: false, item: null, hdr: null };
  const flow = new Flow(out, size, src, fonts, (f) => {
    if (!state.started) {
      const h = fit(fonts.bold, `Answer key  ·  ${o.title}`, 14, 10, size[0] - 2 * M);
      f.text(h.s, M, f.y + 14, h.size, true);
      f.y += 30;
      state.started = true;
    }
    state.hdr = null;
    state.pendingHeader = state.item?.answerHeader || null;
  });
  const flushHeader = async () => {
    if (state.pendingHeader) {
      flow.y += (await flow.stamp(state.pendingHeader)) + 4;
      state.hdr = state.pendingHeader.file;
      state.pendingHeader = null;
    }
  };
  const note = (n) => o.where && (o.where.a[n] = { p: out.getPageCount() - 1, y: Math.round(flow.y) });
  let grid = [];
  const flushGrid = async () => {
    if (!grid.length) return;
    const colW = Math.max(...grid.map(([, it]) => (it.answer[0].x1 - it.answer[0].x0) * 1.15)) + 28 + 36;
    const cols = Math.max(1, Math.floor((size[0] - 2 * M) / colW));
    flow.ensure(40);
    for (let k = 0; k < grid.length; k += cols) {
      flow.ensure(24);
      for (const [j, [n, it]] of grid.slice(k, k + cols).entries()) {
        const x = M + j * colW;
        note(n);
        flow.text(`Q${n}`, x, flow.y + 12, 9, true);
        await flow.stamp(it.answer[0], x + 28);
      }
      flow.y += 22;
    }
    grid = [];
  };
  for (const [i, it] of items.entries()) {
    if (it.insert) continue;
    const n = it.num ?? i + 1;
    if (it.answer.length === 1 && it.answer[0].cell) {
      grid.push([n, it]);
      continue;
    }
    await flushGrid();
    state.item = it;
    const head = `Q${n}  ·  ${it.label}${marksText(it.marks)}`;
    if (!it.answer.length) {
      flow.ensure(2 * CAP_H);
      note(n);
      flow.caption(head);
      flow.text("Markscheme not available for this question.", M, flow.y + 9, 9, false, rgb(0.7, 0.2, 0.2));
      flow.y += 24;
      continue;
    }
    const needHdr = it.answerHeader && state.hdr !== it.answerHeader.file;
    const need = CAP_H + (await flow.heightOf(it.answer[0])) + (needHdr ? await flow.heightOf(it.answerHeader) : 0);
    if (!(flow.page && flow.bottom - flow.y >= 0.85 * need)) flow.ensure(need);
    if (needHdr && !state.pendingHeader && state.hdr !== it.answerHeader.file) state.pendingHeader = it.answerHeader;
    await flushHeader();
    note(n);
    flow.caption(head);
    for (const r of it.answer) {
      const h = await flow.heightOf(r);
      if (!flow.fitsShrunk(h)) flow.ensure(h);
      await flushHeader();
      flow.y += (await flow.stamp(r)) + 4;
    }
    flow.y += 8;
  }
  state.item = null;
  await flushGrid();
}

function footers(out, title, fonts) {
  const pages = out.getPages();
  pages.forEach((p, i) => {
    const { width } = p.getSize();
    const label = `${i + 1} / ${pages.length}`;
    p.drawText(fit(fonts.regular, title, 7.5, 7.5, width - 2 * M - 60).s, { x: M, y: 18, size: 7.5, font: fonts.regular, color: GRAY });
    p.drawText(label, { x: width - M - fonts.regular.widthOfTextAtSize(label, 7.5), y: 18, size: 7.5, font: fonts.regular, color: GRAY });
  });
}

const slug = (s) => s.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 60) || "paper";

async function newDoc(title) {
  const out = await PDFDocument.create();
  out.setTitle(title);
  out.setCreator("piraibqp");
  const fonts = { regular: await out.embedFont(StandardFonts.Helvetica), bold: await out.embedFont(StandardFonts.HelveticaBold) };
  return { out, fonts };
}

/**
 * items: [{label, marks, regions:[{file,page,y0,y1}], answer:[{file,page,y0,y1,cell?,x0?,x1?}], answerHeader}]
 * o: {title, header: [lines], outDir, answerKey: appended|separate|none, space: none|lines, cover (page-1 header),
 *     captions, file (output name without .pdf), sources: [{title, session, paperUrl, msUrl, textsUrl, questions}]}
 * item extras: lines (own number of writing lines), breaks (Map region index -> marks: lines after each part),
 *     lined/mcq/noSpace (no lines), blank (plain space in points)
 * Returns the files written, with .where: {q: {num: {p, y, p2, y2}}, a: {num: {p, y}}, key: {file, p} | null}:
 * where each question and its answer are (page from 0, points from the top), so a reader can go to them.
 */
export async function build(items, o) {
  fs.mkdirSync(o.outDir, { recursive: true });
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:]/g, "").replace("T", "-");
  const name = (o.file || `${slug(o.title)}_${stamp}`).replace(/[\\/:*?"<>|\x00-\x1f]+/g, "-"); // o.file: an exact output name
  let base = path.join(o.outDir, name);
  for (let k = 2; fs.existsSync(`${base}.pdf`); k++) base = path.join(o.outDir, `${name} ${k}`);
  const src = new Sources();
  const outs = [];
  const where = { q: {}, a: {}, key: null };
  o = { ...o, where };
  const { out, fonts } = await newDoc(o.title);
  await questions(out, items, o, src, fonts);
  if (o.answerKey === "appended") where.key = { file: 0, p: out.getPageCount() };
  if (o.answerKey === "appended") await answerKey(out, items, o, src, fonts); // starts on a new page
  if (o.sources?.length) sourcesPage(out, o, fonts);
  footers(out, o.title, fonts);
  fs.writeFileSync(`${base}.pdf`, await out.save());
  outs.push(`${base}.pdf`);
  if (o.answerKey === "separate") {
    const k = await newDoc(`${o.title} (answer key)`);
    await answerKey(k.out, items, o, src, k.fonts);
    footers(k.out, `${o.title} (answer key)`, k.fonts);
    fs.writeFileSync(`${base} key.pdf`, await k.out.save());
    outs.push(`${base} key.pdf`);
    where.key = { file: 1, p: 0 };
  }
  outs.where = where;
  return outs;
}

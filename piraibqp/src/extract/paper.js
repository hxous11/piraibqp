// Cut a question paper into verbatim question regions: [{page, y0, y1}] per question.
// Page furniture (header, footer code, "Turn over", continuation markers, blank pages) is
// excluded by trimming the crop rectangles, never by editing content. Deterministic.
export const HEADER_Y = 58;
export const FOOTER_Y = 780;
export const START = /^\s*(\d{1,3})\s*\.(?:\s|$)/;
export const SECTION = /^\s*(Section|Abschnitt|Sección|Partie)\s+[A-Z]\b/i;
const MARKER = /^(\(.*(continu|fortsetz|suite|continú)[\s\S]*\)|Question \d+ continued\.?)\s*$/i;
const BLANK = /(do not write|ne rien écrire|ne pas écrire|nicht beschriften|no escriba)/i;
const MARKS = /\[(\d{1,2})\]|[[(](\d{1,2}) ?marks?[\])]/gi;
// looser question starts for any PDF (worksheets, Google Docs): "1." "1)" "Q1" "Question 1"
const LOOSE_START = /^\s*(?:Q(?:uestion)?\.?\s*)?(\d{1,3})\s*[.)](?:\s|$)|^\s*Q(?:uestion)?\.?\s*(\d{1,3})(?:\s*[:.\-–]|\s|$)/i;
const MAXMARKS = /\[\s*Maximum marks?:\s*(\d{1,3})\s*\]/i;
const PART = /^\s*\(([a-z])\)(?:\s|$)/gm;
const REFS = /^(Disclaimer|Haftungsausschluss|Descargo de responsabilidad|Exclusion de responsabilité|Avertissement)\b/i;
const WORDS = /[A-Za-zÀ-ÿ]{3,}/;

export function isBlankPage(blocks) {
  const body = blocks.filter((b) => b.y0 >= HEADER_Y && b.y0 < FOOTER_Y && (b.text || b.img));
  const text = body.map((b) => b.text).join(" ");
  // "Please do not write on this page." (English papers: one block; trilingual papers: three languages)
  return body.length > 0 && body.length <= 12 && text.length < 400 && BLANK.test(text);
}

/** Where a page's content starts: below HEADER_Y, and below a page number or paper code that reaches past it. */
const CODE_LINE = /^\s*([–-]\s*\d+\s*[–-]|[MN]\d\d\/\d\/\S+|\d{4}\s*[–-]\s*\d{4}[A-Z]?)\s*$/;
const belowHeader = (blocks) =>
  Math.max(HEADER_Y, ...blocks.flatMap((b) => b.lines || []).filter((l) => l.y0 < HEADER_Y + 14 && l.y1 > HEADER_Y && CODE_LINE.test(l.text)).map((l) => l.y1 + 1));

const hasText = (blocks) => blocks.some((b) => b.img || WORDS.test(b.text.replace(/[\x00-\x1f�]/g, " ")));
const isMarker = (b) => !b.img && MARKER.test(b.text) && b.text.length <= 90;

/**
 * fromPage: skip front matter (markschemes start with numbered examiner instructions).
 * loose: any PDF, not only IB papers: lines instead of text blocks, numbers anywhere in the left column
 * (the leftmost numbers on the page), "1)" / "Q1" too, and only a thin page margin treated as header/footer.
 * byLine: an IB document whose PDF joins a question number to the text above it (Economics markschemes), so
 * lines are read instead of blocks, and the questions are the run of numbers that covers most pages: numbered
 * notes for examiners before question 1 are all on one page.
 */
export function findQuestions(pages, { fromPage = 0, loose = false, byLine = false } = {}) {
  const starts = []; // [page, y, label]
  const stops = []; // section headers / end of paper
  const blocksOf = (p) => (loose || byLine
    ? pages.get(p).blocks.flatMap((b) => (b.img ? [b] : b.lines.map((l) => ({ ...l, text: l.text.trim(), img: false, lines: [l] }))))
    : pages.get(p).blocks);
  const headerY = (p) => (loose ? 18 : HEADER_Y);
  const footerY = (p) => (loose ? pages.get(p).h - 18 : FOOTER_Y);
  const startOf = (t) => {
    const m = t.match(loose ? LOOSE_START : START);
    return m ? Number(m[1] ?? m[2]) : 0;
  };
  let expected = 1;
  for (let p = fromPage; p < pages.n; p++) {
    const blocks = blocksOf(p);
    if (isBlankPage(blocks)) continue;
    const sorted = [...blocks].sort((a, c) => a.y0 - c.y0);
    // loose: question numbers sit in the leftmost column of numbered lines on the page
    const numbered = sorted.filter((b) => !b.img && startOf(b.text));
    const col = numbered.length ? Math.min(...numbered.map((b) => b.x0)) : 0;
    for (const b of sorted) {
      if (b.img || b.y0 < headerY(p) || b.y0 >= footerY(p)) continue;
      // the next number in sequence; allow one gap (a scanned copy can lose a number to OCR)
      const n = startOf(b.text);
      const inMargin = loose ? b.x0 <= col + 12 : b.x0 < 62;
      if (byLine) {
        if (n && inMargin) starts.push([p, b.y0, String(n)]);
        continue;
      }
      if (n && inMargin && (n === expected || (n === expected + 1 && starts.length))) {
        starts.push([p, b.y0, String(n)]);
        expected = n + 1;
      } else if (SECTION.test(b.text) && b.text.length < 60 && starts.length) stops.push([p, b.y0]);
    }
  }
  if (byLine) starts.splice(0, starts.length, ...longestRun(starts));
  if (starts.length)
    for (let p = 0; p < pages.n; p++) {
      const ref = blocksOf(p).find((b) => !b.img && REFS.test(b.text) && b.y0 > 60);
      if (ref) {
        stops.push([p, ref.y0]);
        break;
      }
    }
  const bounds = [...starts.map(([p, y]) => [p, y, "q"]), ...stops.map(([p, y]) => [p, y, "s"])].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const questions = [];
  for (const [p0, y0, label] of starts) {
    const idx = bounds.findIndex((b) => b[0] === p0 && b[1] === y0 && b[2] === "q");
    const end = bounds[idx + 1];
    const q = { label, regions: [], marks: null, parts: [], text: "" };
    const last = end ? end[0] : pages.n - 1;
    for (let p = p0; p <= last; p++) {
      const blocks = blocksOf(p);
      if (p !== p0 && isBlankPage(blocks)) continue;
      // loose documents are often single-spaced lists: cut exactly at line edges so neighbours do not show
      const pad = loose ? 0.5 : 3;
      let top = p === p0 ? y0 - pad : loose ? headerY(p) : belowHeader(pages.get(p).blocks);
      let limit = footerY(p);
      if (end && p === end[0]) limit = end[1] - pad;
      for (const b of blocks) {
        if (b.img || !MARKER.test(b.text) || b.text.length > 90) continue;
        if (b.y0 < 120 && p !== p0) top = Math.max(top, b.y1 + 2);
        else if (b.y0 >= 120) limit = Math.min(limit, b.y0 - 1);
      }
      if (limit - top < (loose ? 6 : 14)) continue;
      // loose: a line belongs here if its middle does (line boxes of single-spaced text overlap)
      const within = (b) => (loose && !b.img ? (b.y0 + b.y1) / 2 >= top && (b.y0 + b.y1) / 2 <= limit : b.y0 >= top - 1 && b.y1 <= limit + 1);
      const inside = blocks.filter((b) => within(b) && (b.text || b.img) && !isMarker(b));
      if (!inside.length || !hasText(inside)) continue;
      let bottom = Math.max(...inside.map((b) => b.y1), pages.drawingBottom(p, top, limit));
      bottom = Math.min(limit, bottom + (loose ? 1 : 4));
      if (bottom - top < 10) continue;
      q.regions.push({ page: p, y0: top, y1: bottom });
    }
    describe(pages, q);
    if (q.regions.length) questions.push(q);
  }
  if (loose && questions.length) {
    // whatever comes before question 1 (title, name line, instructions) is kept, without writing space
    const [p0, y0] = starts[0];
    const pre = [];
    for (let p = 0; p <= p0; p++) {
      const limit = p === p0 ? y0 - 3 : footerY(p);
      const inside = blocksOf(p).filter((b) => b.y1 <= limit + 1 && b.y0 >= headerY(p) - 1 && (b.text || b.img));
      if (!inside.length || !hasText(inside)) continue;
      const top = Math.max(headerY(p), Math.min(...inside.map((b) => b.y0)) - 3);
      const bottom = Math.min(limit, Math.max(...inside.map((b) => b.y1), pages.drawingBottom(p, top, limit)) + 4);
      if (bottom - top >= 8) pre.push({ page: p, y0: top, y1: bottom });
    }
    if (pre.length) questions.preface = pre;
  }
  return questions;
}

/** Of the runs 1, 2, 3... among these [page, y, number], the one that starts on most pages (the later one if equal). */
function longestRun(marks) {
  let best = [];
  marks.forEach(([, , n], i) => {
    if (n !== "1") return;
    const run = [marks[i]];
    for (const m of marks.slice(i + 1)) if (Number(m[2]) === run.length + 1) run.push(m);
    if (startPages(run) >= startPages(best)) best = run;
  });
  return best;
}
const startPages = (run) => new Set(run.map((r) => r[0])).size;

/** "Each question is worth [10 marks]." on the first pages of a paper that prints no marks beside its questions. */
export function marksEach(pages) {
  for (let p = 0; p < Math.min(pages.n, 3); p++) {
    const m = pages.get(p).blocks.map((b) => b.text).join(" ").match(/each question (?:is worth|carries) \[?\s*(\d{1,2}) marks?/i);
    if (m) return Number(m[1]);
  }
  return null;
}

function describe(pages, q) {
  const texts = [];
  let total = 0;
  let max = null;
  for (const r of q.regions) {
    const t = pages.textIn(r.page, r.y0, r.y1);
    texts.push(t);
    for (const m of t.matchAll(MARKS)) total += Number(m[1] ?? m[2]);
    const mm = t.match(MAXMARKS);
    if (mm) max = Number(mm[1]);
    for (const m of t.matchAll(PART)) if (m[1] === String.fromCharCode(97 + q.parts.length)) q.parts.push(m[1]);
  }
  q.text = texts.join("\n").replace(/[ \t]*[\x00-\x08\x0b-\x1f�]+[ \t]*/g, " ").trim();
  q.marks = max ?? (total || null);
}

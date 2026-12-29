// The local index: subjects, document listings, syllabus, extracted questions and a small PDF cache.
// Everything here is plain JSON under dataDir(); PDFs are kept only up to a size cap and fetched
// again when a build needs one that was trimmed.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { remove, rename, tryRemove } from "./files.js";
import { buildModel, classifyQuestion, MODEL_VERSION, TAG_VERSION } from "./classify.js";
import { contentRegions, findSections, linesForWords } from "./extract/language.js";
import { builtInGuide } from "./guides.js";
import { findAnswers } from "./extract/markscheme.js";
import { metaFromTitle, pairKey } from "./extract/meta.js";
import { findQuestions, marksEach } from "./extract/paper.js";
import { openPdf, Pages } from "./pdf.js";
import { readJSON, settings, sub, writeJSON } from "./paths.js";
import { SAFE_SLUG, Site } from "./site.js";
import { parseGuide } from "./syllabus.js";

const DAY = 864e5;
const TOPIC_DAYS = 30; // a subject's topics/subtopics (from its guide)
const LIST_DAYS = 14; // a subject's list of papers (new sessions appear twice a year; "Clear cache" re-reads)
const EXTRACT_VERSION = 3;
const MS_VERSION = 2; // markschemes only
const LANG_VERSION = 2; // extra fields for language acquisition documents (sections, whole pages)
// a reading text the IB removed from the published paper cannot be practised
const REMOVED = /(removed|supprimé|eliminado|entfernt|rimosso|verwijderd)[^.]{0,40}(copyright|droits d.auteur|derechos de autor|urheberrecht|diritti d.autore|auteursrecht)/i;
// the extract a question is about was removed from the published paper: it cannot be answered
const NO_TEXT = /\b(texts?|extracts?|articles?|passages?)( has been| have been)? removed (for|due to) copyright/i;
const INDEX_VERSION = 5;
const LANGUAGE_COURSE = / (A Literature|A Language and Literature|A1|A2|B|ab initio)$/i;

/** A written paper read before 0.8.2, with no marks beside its questions: "each question is worth..." was not looked for. */
const noMarksRead = (x) => x.each === undefined && x.questions?.length > 0 && x.questions.length < 20 && x.questions.every((q) => !q.marks);

const fileId = (slug) => {
  if (!SAFE_SLUG.test(slug) || slug.includes("..")) throw new Error(`Unexpected id: ${slug}`);
  return slug;
};

export const isEnglishSubject = (name) => /^english\b/i.test(name) || !LANGUAGE_COURSE.test(name);
/** Language acquisition (Language B, ab initio): papers in the language itself, practised by skill. */
export const isAcquisition = (name) => / (B|ab initio)$/i.test(name);
const listed = (name) => isAcquisition(name) || isEnglishSubject(name);

const sessionKey = (s) => {
  const m = (s || "").match(/(May|November) (\d{4})/);
  return m ? Number(m[2]) * 2 + (m[1] === "November" ? 1 : 0) : 0;
};
export const sessionYear = (s) => Number((s || "").match(/\d{4}/)?.[0] || 0);
const fresh = (obj, days) => obj && Date.now() - (obj.synced || 0) < days * DAY;

export class Library {
  constructor() {
    this.site = null;
    this.docs = new Map(); // extracted documents read from disk once per run
    this.tagSets = new Map(); // tag file -> {file, key, map: Map(question id -> {codes, share}), dirty}
    this.tagsFor = new WeakMap(); // syllabus -> its tag set (several subjects can be open at once)
    this.loading = new Map(); // slug -> download or extraction under way (never done twice at the same time)
    this.touched = new Set(); // PDFs used in this run: never trimmed from the cache while it runs
  }

  async browser() {
    if (!this.site) this.site = new Site();
    return this.site;
  }

  async close() {
    this.saveTags();
    this.site = null;
  }

  // ---------- subjects
  async subjects({ refresh = false } = {}) {
    const file = sub("index", "subjects.json");
    let idx = readJSON(file, null);
    if (refresh || !fresh(idx, 14)) {
      try {
        idx = { synced: Date.now(), list: await (await this.browser()).subjects() };
        writeJSON(file, idx);
      } catch (e) {
        if (!idx?.list) throw e; // site down: the last list still opens the subjects already read
      }
    }
    return idx.list.filter((s) => listed(s.name)).map((s) => ({ ...s, acq: isAcquisition(s.name) })).sort((a, b) => a.name.localeCompare(b.name));
  }

  // ---------- documents of a subject (English only; language acquisition: in the language, no listening papers)
  async listing(subject, { refresh = false } = {}) {
    const file = sub("index", "subjects", `${fileId(subject.slug)}.json`);
    let idx = readJSON(file, null);
    if (refresh || !fresh(idx, LIST_DAYS) || idx.v !== INDEX_VERSION) {
      let entries = idx?.raw && !refresh && fresh(idx, LIST_DAYS) ? idx.raw : null;
      if (!entries) {
        try {
          entries = await (await this.browser()).listing(subject.slug);
        } catch (e) {
          if (!idx?.raw) throw e;
          entries = idx.raw; // offline or site busy: use the last list
        }
      }
      idx = { v: INDEX_VERSION, synced: idx?.raw && !refresh && fresh(idx, LIST_DAYS) ? idx.synced : Date.now(), raw: entries,
        entries: entries.map((e) => ({ ...e, meta: metaFromTitle(e.title) })) };
      writeJSON(file, idx);
    }
    const acq = isAcquisition(subject.name);
    return idx.entries.filter((e) => e.session && (acq ? e.meta.part !== "listening" : e.meta.language === "English"));
  }

  /**
   * Question papers (with their markscheme entry) for the chosen levels. Language acquisition: each paper
   * gets a role, "reading" (with its text booklet) or "writing"; listening papers and lone text booklets go.
   */
  papers(entries, levels, { acq = false, lit = false } = {}) {
    const ms = new Map(entries.filter((e) => e.meta.kind === "markscheme").map((e) => [pairKey(e.meta, e.session), e]));
    const texts = new Map(entries.filter((e) => e.meta.kind === "paper" && e.meta.part === "texts").map((e) => [pairKey(e.meta, e.session), e]));
    const booklets = entries.filter((e) => e.meta.kind === "paper" && (e.meta.part === "texts" || e.meta.part === "booklet"));
    const tag = (e) => (e && acq ? { ...e, acq } : e);
    return entries
      .filter((e) => e.meta.kind === "paper" && (!e.meta.level || levels.includes(e.meta.level)))
      .filter((e) => (acq ? e.meta.part !== "texts" && e.meta.part !== "listening" : e.meta.part !== "texts" && e.meta.part !== "booklet"))
      .map((e) => {
        const key = pairKey(e.meta, e.session);
        const out = { ...tag(e), ms: tag(ms.get(key)) || null };
        if (acq) {
          out.texts = tag(texts.get(key)) || null;
          out.role = e.meta.part === "reading" || out.texts ? "reading" : "writing";
        } else {
          // the case study / source / resource booklet the paper's questions are about (read like a text booklet)
          const b = bookletFor(e, booklets);
          out.texts = b ? { ...b, acq: true, booklet: true } : null;
          if (lit) out.lit = true;
        }
        return out;
      })
      .filter((e) => !acq || e.role === "writing" || e.texts)
      .sort((a, b) => sessionKey(b.session) - sessionKey(a.session) || (a.meta.paper || "").localeCompare(b.meta.paper || ""));
  }

  // ---------- syllabus from the latest English subject guide
  /** maxYear: the newest exam session we have papers for (a guide for exams not yet sat is skipped). */
  async syllabus(subject, { refresh = false, maxYear = 9999 } = {}) {
    // a guide written out by hand (its PDF text cannot be read): nothing to download
    const own = builtInGuide(subject.name);
    if (own) {
      const synced = 20261215; // changes only when the written-out list does (the saved question tags depend on it)
      return { synced, modelV: MODEL_VERSION, guide: own.guide, year: own.year, themes: own.themes.map((t) => ({ ...t, subs: t.subs.map(({ text, ...s }) => s) })), model: buildModel(own.themes) };
    }
    const file = sub("index", "syllabus", `${fileId(subject.slug)}.json`);
    const old = readJSON(file, null);
    // topic index: re-read monthly, or at once when the matching method changed (the model is rebuilt from the guide)
    if (old?.synced && !refresh && fresh(old, TOPIC_DAYS) && old.modelV === MODEL_VERSION) return old;
    let guide, bytes;
    try {
      guide = await this.latestGuide(subject.name, maxYear, refresh || !!old);
      if (!guide) return old;
      bytes = await (await this.browser()).download(guide.slug);
    } catch (e) {
      if (old) return old; // offline or site busy: the saved topics are fine
      throw e;
    }
    const parsed = parseGuide(new Pages(openPdf(bytes)));
    if (!parsed) return old;
    const syl = { synced: Date.now(), modelV: MODEL_VERSION, guide: guide.title, year: guide.year, themes: parsed.themes.map((t) => ({ ...t, subs: t.subs.map(({ text, ...s }) => s) })), model: buildModel(parsed.themes) };
    writeJSON(file, syl);
    return syl;
  }

  async latestGuide(subjectName, maxYear = 9999, refresh = false) {
    const file = sub("index", "guides", `${subjectName.replace(/[^A-Za-z0-9]+/g, "_")}.json`);
    let idx = readJSON(file, null);
    if (refresh || !fresh(idx, TOPIC_DAYS)) {
      idx = { synced: Date.now(), list: await (await this.browser()).guidesFor(subjectName) };
      writeJSON(file, idx);
    }
    const norm = (s) => s.toLowerCase().replace(/[^a-z]+/g, " ").trim();
    const want = norm(subjectName);
    const cands = idx.list
      .filter((g) => /english/i.test(g.title) && /guide/i.test(g.title) && !/teacher support|tsm/i.test(g.title))
      .filter((g) => norm(g.trail.at(-1) || "") === want || norm(g.title).startsWith(`${want} guide`))
      .map((g) => {
        const year = Number(g.title.match(/guide (\d{4})/i)?.[1] || 0);
        const upd = g.title.match(/update (\w{3})(\d{4})/i);
        const updKey = upd ? Number(upd[2]) * 12 + "janfebmaraprmayjunjulaugsepoctnovdec".indexOf(upd[1].toLowerCase()) / 3 : 0;
        return { ...g, year, updKey };
      })
      .sort((a, b) => b.year - a.year || b.updKey - a.updKey);
    return cands.find((g) => g.year <= maxYear) || cands.at(-1) || null;
  }

  // ---------- PDFs: small LRU cache
  pdfPath(slug) {
    return sub("cache", `${slug === "x" ? "x" : fileId(slug)}.pdf`);
  }

  once(key, fn) {
    if (!this.loading.has(key)) this.loading.set(key, fn().finally(() => this.loading.delete(key)));
    return this.loading.get(key);
  }

  pdf(slug) {
    return this.once(`pdf ${slug}`, () => this.fetchPdf(slug));
  }

  async fetchPdf(slug) {
    const p = this.pdfPath(slug);
    this.touched.add(p);
    if (fs.existsSync(p)) {
      const now = new Date();
      try {
        fs.utimesSync(p, now, now);
      } catch {} // only the order of the cache
      return p;
    }
    const bytes = await (await this.browser()).download(slug);
    const tmp = `${p}.${process.pid}.part`; // a cut-off download never looks like a cached PDF
    fs.writeFileSync(tmp, bytes);
    rename(tmp, p);
    return p;
  }

  trimCache(keep = this.touched) {
    const cap = settings().cacheLimitMB * 1024 * 1024;
    const dir = path.dirname(this.pdfPath("x"));
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".pdf"))
      .map((f) => ({ f: path.join(dir, f), ...fs.statSync(path.join(dir, f)) }))
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    let total = 0;
    for (const x of files) {
      total += x.size;
      if (total > cap && !keep.has(x.f)) tryRemove(x.f);
    }
  }

  cacheInfo() {
    const dir = path.dirname(this.pdfPath("x"));
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".pdf"));
    return { files: files.length, mb: files.reduce((n, f) => n + fs.statSync(path.join(dir, f)).size, 0) / 1048576 };
  }

  clearCache() {
    remove(path.dirname(this.pdfPath("x")));
    this.docs.clear();
  }

  // ---------- extraction (cached per document as JSON)
  extracted(slug, acq = false) {
    let x = this.docs.get(slug);
    if (x === undefined) {
      x = readJSON(sub("index", "docs", `${fileId(slug)}.json`), null);
      if (!x || x.v !== EXTRACT_VERSION || (x.ms && x.msV !== MS_VERSION) || noMarksRead(x)) x = null;
      if (x) this.docs.set(slug, x);
    }
    return x && (!acq || x.lang === LANG_VERSION) ? x : null;
  }

  extract(entry) {
    return this.once(`extract ${entry.slug} ${!!entry.acq}`, () => this.extractNow(entry));
  }

  async extractNow(entry) {
    const have = this.extracted(entry.slug, entry.acq);
    if (have) return have;
    const bytes = fs.readFileSync(await this.pdf(entry.slug));
    const pages = new Pages(openPdf(bytes));
    const out = { v: EXTRACT_VERSION, slug: entry.slug, sha: crypto.createHash("sha256").update(bytes).digest("hex").slice(0, 16) };
    out.sizes = Array.from({ length: pages.n }, (_, i) => [pages.get(i).w, pages.get(i).h]);
    if (entry.meta.kind === "markscheme") Object.assign(out, { ms: findAnswers(pages), msV: MS_VERSION });
    else {
      out.questions = findQuestions(pages);
      if (out.questions.length && out.questions.every((q) => !q.marks)) out.each = marksEach(pages);
    }
    if (entry.acq) {
      // sections ("Text A"...) with their marks, and the whole content pages (writing tasks, criteria)
      out.lang = LANG_VERSION;
      out.sections = findSections(pages).map(({ text, ...s }) => ({ ...s, total: Number(text.match(/\bTotal\b[\s|:]*(\d{1,3})\b/i)?.[1]) || null, count: questionCount(text), removed: REMOVED.test(text) }));
      const first = entry.booklet ? (pages.n > 1 ? 1 : 0) : out.questions?.[0]?.regions[0]?.page;
      out.content = contentRegions(pages, { fromPage: entry.meta.kind === "markscheme" ? 1 : first ?? 1 });
      out.count = questionCount(out.content.map((r) => pages.textIn(r.page, r.y0, r.y1)).join("\n"));
      if (entry.meta.kind !== "markscheme") out.lines = linesForWords(out.content.map((r) => pages.textIn(r.page, r.y0, r.y1)).join(" "), entry.meta.level);
    }
    writeJSON(sub("index", "docs", `${fileId(entry.slug)}.json`), out);
    this.docs.set(entry.slug, out);
    return out;
  }

  /**
   * Make sure these documents are extracted (downloading the ones not cached), two at a time.
   * entries: papers or markscheme entries. progress(done, total).
   */
  async prepare(entries, progress = () => {}) {
    const todo = [...new Map(entries.filter(Boolean).filter((e) => !this.extracted(e.slug, e.acq)).map((e) => [e.slug, e])).values()];
    let done = 0;
    const failed = [];
    let stop = null;
    const worker = async () => {
      while (todo.length && !stop) {
        const e = todo.shift();
        try {
          await this.extract(e);
        } catch (err) {
          if (err?.constructor?.name === "SiteError") stop = err;
          else failed.push({ title: e.title, error: String(err.message || err).split("\n")[0] });
        }
        progress(++done, done + todo.length);
      }
    };
    const total = todo.length;
    await Promise.all([worker(), worker()]);
    if (stop) throw stop;
    this.trimCache();
    return { fetched: total - failed.length, failed };
  }

  // ---------- subtopic tags, saved per subject (only re-done when the guide or the matching method changes)
  useTags(subject, syllabus) {
    if (!syllabus) return; // no guide: nothing to match, nothing to save
    const file = sub("index", "tags", `${fileId(subject.slug)}.json`);
    const key = `${TAG_VERSION}|${syllabus.synced}|${syllabus.guide}`;
    let set = this.tagSets.get(file);
    if (set?.key !== key) {
      const saved = readJSON(file, null);
      set = { file, key, map: new Map(saved?.key === key ? Object.entries(saved.tags || {}) : []), dirty: false };
      this.tagSets.set(file, set);
    }
    this.tagsFor.set(syllabus, set);
  }

  saveTags() {
    for (const set of this.tagSets.values()) {
      if (!set.dirty) continue;
      writeJSON(set.file, { key: set.key, tags: Object.fromEntries(set.map) });
      set.dirty = false;
    }
  }

  tagsOf(id, syllabus, text, marks, allow) {
    if (!syllabus) return { codes: [], share: {} };
    const set = this.tagsFor.get(syllabus);
    let t = set?.map.get(id);
    if (!Array.isArray(t?.codes) || !t.share || typeof t.share !== "object") {
      t = classifyQuestion(syllabus.model, text, marks, allow);
      if (set) set.map.set(id, t), (set.dirty = true);
    }
    return t;
  }

  /** All questions of the given papers, tagged with syllabus subtopics ({codes, share} by marks). */
  questions(papers, syllabus) {
    const out = [];
    // SL papers can only be about SL content: never tag them with HL-only subtopics
    const slCodes = syllabus ? new Set(syllabus.themes.flatMap((t) => t.subs).filter((s) => !s.hl).map((s) => s.code)) : null;
    for (const p of papers) {
      const x = this.extracted(p.slug);
      if (!x) continue;
      const ms = p.ms ? this.extracted(p.ms.slug)?.ms : null;
      const mcq = /^1A?$/.test(p.meta.paper || "") && x.questions.length >= 20 && x.questions.every((q) => !q.marks) && !x.each;
      for (const q of x.questions) {
        // English A: a text to analyse (paper 1) or an essay question (paper 2), no marks printed; texts the IB
        // removed from the published paper cannot be analysed
        if (p.lit && /removed for copyright reasons/i.test(q.text) && q.text.replace(/removed for copyright reasons/gi, "").replace(/\s+/g, " ").length < 400) continue;
        if (!p.lit && NO_TEXT.test(q.text)) continue;
        const answer = ms ? (ms.cells?.[q.label] ? [{ ...ms.cells[q.label], cell: true }] : ms.rows?.[q.label] || []) : [];
        const id = `${p.slug}#${q.label}`;
        const marks = q.marks ?? (mcq ? 1 : p.lit ? (p.meta.paper === "1" ? 20 : 30) : x.each || null);
        const tags = this.tagsOf(id, syllabus, q.text, marks, p.meta.level === "SL" ? slCodes : null);
        out.push({
          id,
          mcq: mcq || !!answer[0]?.cell,
          paper: p,
          label: q.label,
          marks,
          regions: q.regions,
          text: q.text,
          answer,
          answerHeader: ms?.header && answer.length && !answer[0].cell ? ms.header : null,
          topics: tags.codes,
          share: tags.share,
          ...(p.lit ? { lines: p.meta.paper === "1" ? 70 : 90 } : {}),
        });
      }
    }
    return out;
  }

  /**
   * Language acquisition items: a reading text with its questions ("Text A"), or a whole writing paper.
   * Regions carry the document they come from (questions and texts are separate PDFs).
   */
  languageItems(papers) {
    const out = [];
    const on = (doc, regions) => regions.map((r) => ({ ...r, doc }));
    for (const p of papers) {
      const x = this.extracted(p.slug, true);
      if (!x) continue;
      const ms = p.ms ? this.extracted(p.ms.slug, true) : null;
      const base = { paper: p, mcq: false, text: "", answerHeader: null, topics: [p.role], share: { [p.role]: 1 } };
      if (p.role === "writing") {
        if (!x.content?.length) continue;
        out.push({ ...base, id: `${p.slug}#W`, kind: "writing", label: "Writing", marks: 30, lines: x.lines,
          regions: on(p.slug, x.content), answer: ms ? on(p.ms.slug, ms.content || []) : [] });
        continue;
      }
      const t = p.texts ? this.extracted(p.texts.slug, true) : null;
      if (!t) continue;
      const byKey = (list, k) => (list || []).find((s) => s.key === k);
      const paired = (x.sections || []).filter((s) => byKey(t.sections, s.key) && !byKey(t.sections, s.key).removed);
      if (paired.length) {
        for (const s of paired) {
          const a = byKey(ms?.sections, s.key);
          out.push({ ...base, id: `${p.slug}#${s.key}`, kind: "reading", label: `Text ${s.key}`, marks: a?.total || s.count || 1, lined: true,
            regions: [...on(p.texts.slug, byKey(t.sections, s.key).regions), ...on(p.slug, s.regions)], answer: a ? on(p.ms.slug, a.regions) : [] });
        }
      } else if (x.content?.length && t.content?.length) {
        // no lettered sections: all the texts, then all the questions
        const total = (ms?.sections || []).reduce((n, s) => n + (s.total || 0), 0);
        out.push({ ...base, id: `${p.slug}#R`, kind: "reading", label: "Reading", marks: total || x.count || 1, lined: true,
          regions: [...on(p.texts.slug, t.content), ...on(p.slug, x.content)], answer: ms ? on(p.ms.slug, ms.content || []) : [] });
      }
    }
    return out;
  }
}

const BOOKLET_RANK = (e) => (/case study/i.test(e.title) ? 3 : e.meta.part === "texts" || /source|resource/i.test(e.title) ? 2 : 1);

/**
 * A paper's separate booklet: same session, paper number and language; zone and level the same, or not given on
 * one of them ("paper 1 case study HLSL" serves the HL and the SL paper). A case study beats a pre-released statement.
 */
function bookletFor(paper, booklets) {
  const m = paper.meta;
  const same = (a, b) => (a && b ? (a === b ? 2 : 0) : 1);
  let best = null;
  let bestScore = 0;
  for (const b of booklets) {
    if (b.session !== paper.session || b.meta.language !== m.language || (b.meta.paper || "") !== (m.paper || "")) continue;
    const tz = same(b.meta.tz, m.tz);
    const lv = same(b.meta.level, m.level);
    if (!tz || !lv) continue;
    const score = BOOKLET_RANK(b) * 10 + tz * 3 + lv;
    if (score > bestScore) [best, bestScore] = [b, score];
  }
  return best;
}

/** Distinct question numbers ("12." / "12 " at a line start) in a block of text. */
function questionCount(text) {
  const nums = new Set();
  for (const m of (text || "").matchAll(/^\s*(\d{1,2})\s*[.)]?(?=\s|$)/gm)) if (Number(m[1]) > 0 && Number(m[1]) <= 80) nums.add(m[1]);
  return nums.size;
}

export { sessionKey };

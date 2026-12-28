// The build pipeline, shared by the terminal flow (cli.js) and the web app (web/server.js):
// open a subject → search papers for matching questions → pick them by marks → assemble the PDF.
// No prompts or printing here; callers pass callbacks for progress and warnings.
import fs from "node:fs";
import path from "node:path";
import { build } from "./compose.js";
import { contentRegions } from "./extract/language.js";
import { findQuestions } from "./extract/paper.js";
import { openPdf, Pages } from "./pdf.js";
import { sessionKey, sessionYear } from "./library.js";
import { dataDir, readJSON, settings, sub, writeJSON } from "./paths.js";
import { BASE, SiteError } from "./site.js";
import { PaperQueue } from "./search.js";
import { hasAnswerSpace, partsOf } from "./space.js";
import { topicGroups } from "./topics.js";

export const MAX_MARKS = 150;

/** A build stopped on purpose (the user went back): nothing of it is kept. */
export class Cancelled extends Error {
  constructor() {
    super("Cancelled");
    this.name = "Cancelled";
  }
}
export const MAX_FETCH = 60; // new papers per build at most: about a minute of downloads
export const wantFor = (m) => Math.max(m * 2, m + 20); // enough to choose from and spread over topics

/** "N25 P1B TZ1" (+ " HL" when both levels are in the paper). */
export const shortRef = (e, withLevel) =>
  [`${e.session.startsWith("Nov") ? "N" : "M"}${e.session.slice(-2)}`, `P${e.meta.paper || "?"}`, e.meta.tz, withLevel ? e.meta.level : null].filter(Boolean).join(" ");

/** "case study", "source booklet", "text booklet"... from a booklet's title. */
export const bookletName = (e) =>
  (e.title.match(/case study|pre-?released? statement|resources? booklet|source booklet|text booklet/i)?.[0] || "booklet").toLowerCase().replace("resources", "resource");

const SUBJECT_CODES = {
  biology: "BIO", chemistry: "CHEM", physics: "PHYS", "mathematics analysis and approaches": "MAA",
  "mathematics applications and interpretation": "MAI", economics: "ECON", "environmental systems and societies": "ESS",
  psychology: "PSYCH", "computer science": "CS", "business management": "BM", geography: "GEOG", history: "HIST",
  "sports exercise and health science": "SEHS", "design technology": "DT", "global politics": "GP", philosophy: "PHIL",
  "social and cultural anthropology": "SCA", "english a literature": "ENG LIT", "english a language and literature": "ENG LL",
};
export const subjectCode = (name) => SUBJECT_CODES[name.toLowerCase().replace(/[^a-z]+/g, " ").trim()] || name;

/** Consecutive selected codes as ranges: ["1.2","1.3","1.4","1.7"] -> ["1.2-1.4","1.7"] (prefixes like "SL " dropped). */
export function codeRuns(all, got) {
  const short = (c) => c.replace(/^(SL|AHL) ?/, "").replace(/^Structure ?/, "S").replace(/^Reactivity ?/, "R");
  const runs = [];
  let run = [];
  for (const c of all) {
    if (got.includes(c)) run.push(c);
    else if (run.length) runs.push(run), (run = []);
  }
  if (run.length) runs.push(run);
  return runs.map((r) => (r.length > 2 ? `${short(r[0])}-${short(r.at(-1))}` : r.map(short).join(" ")));
}

/** "BIO HL A 30m 12-12" (a day-month stamp; a number is added if the name is taken). */
export function paperFileName(subject, level, parts, marks) {
  const topics = parts.length > 4 ? `${parts.slice(0, 3).join(" ")} +${parts.length - 3}` : parts.join(" ");
  const d = new Date();
  const stamp = `${String(d.getDate()).padStart(2, "0")}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  return [subjectCode(subject), level, topics, `${marks}m`, stamp].filter(Boolean).join(" ").replace(/[\\/:*?"<>|]+/g, "-");
}

const shuffle = (a) => {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

/**
 * Pick questions up to a mark target, spreading over the chosen subtopics; within a subtopic the questions
 * that are most about the chosen subtopics come first (fit: 0..1), the rest in random order.
 */
export function pickByMarks(qs, target, laneOf = (q) => q.topics[0] || "?", fit = () => 1) {
  const byTopic = new Map();
  const ranked = shuffle([...qs]).map((q) => [q, fit(q) >= 0.7 ? 0 : 1]).sort((a, b) => a[1] - b[1]).map(([q]) => q);
  for (const q of ranked) {
    const k = laneOf(q);
    if (!byTopic.has(k)) byTopic.set(k, []);
    byTopic.get(k).push(q);
  }
  const lanes = [...byTopic.values()];
  const out = [];
  let total = 0;
  while (lanes.some((l) => l.length) && total < target) {
    for (const lane of lanes) {
      const i = lane.findIndex((q) => total + (q.marks || 1) <= target * 1.1);
      if (i < 0) {
        lane.length = 0;
        continue;
      }
      const [q] = lane.splice(i, 1);
      out.push(q);
      total += q.marks || 1;
      if (total >= target) break;
    }
  }
  return out;
}

/**
 * Long questions (Economics: 20 to 40 marks) can leave a paper well short of its target with none that fits the
 * gap: then one more is added if going over brings the total closer than stopping short.
 */
function closer(qs, out, target) {
  const short = target - marksOf(out);
  if (short <= target * 0.1) return out;
  const rest = qs.filter((q) => !out.includes(q) && (q.marks || 1) < 2 * short).sort((a, b) => Math.abs((a.marks || 1) - short) - Math.abs((b.marks || 1) - short));
  return rest.length ? [...out, rest[0]] : out;
}

/** "Paper 1", "Paper 2"... a question's paper type ("1A"/"1B" are both paper 1 parts but kept apart). */
export const typeOf = (q) => (q.mcq ? "MCQ" : `P${q.paper.meta.paper || "?"}`);

/**
 * Pick across every paper type that has matching questions, like a mock exam: multiple choice is about 30% of
 * the marks (old papers have many one-mark questions, which would otherwise fill the paper), the rest is shared
 * evenly between the written paper types (paper 1B, 2, 3...), and marks a type cannot fill go to the others.
 */
export function pickAcrossTypes(qs, target, laneOf, fit) {
  const marks = (l) => l.reduce((n, q) => n + (q.marks || 1), 0);
  const groups = new Map();
  for (const q of qs) {
    const t = typeOf(q);
    if (!groups.has(t)) groups.set(t, []);
    groups.get(t).push(q);
  }
  if (groups.size < 2) return closer(qs, pickByMarks(qs, target, laneOf, fit), target);
  const written = [...groups.keys()].filter((t) => t !== "MCQ");
  const share = new Map();
  const mcq = groups.get("MCQ");
  if (mcq) share.set("MCQ", Math.min(marks(mcq), written.length ? Math.round(target * 0.3) : target));
  // the rest, evenly over the written types; what one cannot fill is passed on (smallest supply first)
  let left = target - (share.get("MCQ") || 0);
  const bySupply = written.sort((x, y) => marks(groups.get(x)) - marks(groups.get(y)));
  bySupply.forEach((t, i) => {
    const s = Math.min(marks(groups.get(t)), Math.round(left / (bySupply.length - i)));
    share.set(t, s);
    left -= s;
  });
  if (left > 0 && mcq) share.set("MCQ", Math.min(marks(mcq), share.get("MCQ") + left));
  const out = [];
  for (const [t, m] of share) if (m > 0) out.push(...pickByMarks(groups.get(t), m, laneOf, fit));
  const short = target - marks(out);
  if (short > 0) out.push(...pickByMarks(qs.filter((q) => !out.includes(q)), short, laneOf, fit));
  return closer(qs, out, target);
}

// ---------- questions used in the last 14 days are not picked again (unless there are not enough others)
const RECENT_MS = 14 * 24 * 60 * 60 * 1000; // 14 days
export const recentFile = () => sub("index", "recent.json");
export function recentIds() {
  if (settings().avoidRepeats === false) return new Set(); // Settings: questions may repeat
  const now = Date.now();
  const all = readJSON(recentFile(), {});
  return new Set(Object.entries(all).filter(([, t]) => now - t < RECENT_MS).map(([k]) => k));
}
export function rememberUsed(ids) {
  const now = Date.now();
  const all = Object.fromEntries(Object.entries(readJSON(recentFile(), {})).filter(([, t]) => now - t < RECENT_MS));
  for (const id of ids) all[id] = now;
  writeJSON(recentFile(), all);
}
export const qid = (q) => q.id || `${q.paper.slug}#${q.label}`;

const FURNITURE = /^\s*(Do not write solutions on this page\.?|Please do not write on this page\.?)\s*$/i;

/** Writing space after each marked part: the question's regions cut at its parts, with the marks of each. */
export function withParts(item, pages, per) {
  if (per !== "part" || item.mcq || item.lined || item.blank || item.noSpace || item.lines) return item;
  const segs = partsOf(pages, item.regions);
  if (segs.length < 2) return item;
  const regions = [];
  const breaks = new Map();
  for (const sg of segs) {
    regions.push(...sg.regions);
    // a part that already has its own answer lines gets none
    const own = sg.regions.reduce((n, r) => n + pages.answerLines(r.page, r.y0, r.y1), 0) >= 2;
    breaks.set(regions.length - 1, own ? 0 : sg.marks || 1);
  }
  return { ...item, regions, breaks };
}

/** The periodic table page some papers print before question 1 (its heading, or a run of element symbols). */
const ELEMENTS = /\b(?:He|Li|Be|Ne|Na|Mg|Al|Si|Cl|Ar|Ca|Sc|Ti|Cr|Mn|Fe|Co|Ni|Cu|Zn|Ga|Ge|As|Se|Br|Kr|Rb|Sr|Zr|Nb|Mo|Tc|Ru|Rh|Pd|Ag|Cd|In|Sn|Sb|Te|Xe|Cs|Ba|Hf|Ta|Re|Os|Ir|Pt|Au|Hg|Tl|Pb|Bi|Po|At|Rn|Fr|Ra)\b/g;
export const isPeriodicTable = (text) => /periodic table/i.test(text) || (text.match(ELEMENTS) || []).length >= 30;

/**
 * Empty space inside a region (room left for working, a half-empty page) is not copied: the region is cut into
 * the pieces that have something printed in them, wherever there is a gap of at least GAP points. Gaps between
 * the lines of a paragraph or a table are much smaller, so text and diagrams stay whole.
 */
const GAP = 20;
export function pieces(pages, r) {
  const bands = pages.bands(r.page, r.y0, r.y1);
  if (!bands.length) return [r];
  const groups = [];
  for (const [a, d] of bands) {
    const g = groups.at(-1);
    if (g && a - g[1] < GAP) g[1] = Math.max(g[1], d);
    else groups.push([a, d]);
  }
  return groups.map(([a, d]) => ({ ...r, y0: Math.max(r.y0, a - 3), y1: Math.min(r.y1, d + 3) })).filter((x) => x.y1 - x.y0 >= 4);
}

/** An item with its regions cut into pieces (writing space after a part stays after that part's last piece). */
export function compactItem(item, pagesOf) {
  const regions = [];
  const breaks = item.breaks ? new Map() : null;
  for (const [i, r] of item.regions.entries()) {
    regions.push(...pieces(pagesOf(r.file), r));
    if (breaks && item.breaks.has(i)) breaks.set(regions.length - 1, item.breaks.get(i));
  }
  const answer = item.answer.flatMap((r) => (r.cell || !r.file ? [r] : pieces(pagesOf(r.file), r)));
  return { ...item, regions, answer, ...(breaks ? { breaks } : {}) };
}

// ---------- 1. a subject: its documents and, for most subjects, its topics from the latest guide
export async function openSubject(lib, subject, onStatus = () => {}) {
  const acq = !!subject.acq;
  const entries = await lib.listing(subject);
  let syllabus = null;
  let guideFailed = false;
  if (!acq) {
    onStatus(`Reading the latest ${subject.name} guide`);
    try {
      syllabus = await lib.syllabus(subject, { maxYear: Math.max(0, ...entries.map((x) => sessionYear(x.session))) });
    } catch (err) {
      if (err instanceof SiteError) throw err;
      guideFailed = true;
    }
  }
  lib.useTags(subject, syllabus);
  const levels = ["HL", "SL"].filter((l) => entries.some((e) => e.meta.level === l));
  return { subject, acq, entries, syllabus, guideFailed, levels, lit: /^English A/i.test(subject.name) };
}

/**
 * The levels to search for a choice of "HL" or "SL": HL covers the whole course, so its papers and the SL papers
 * (whose questions are on the same SL content) are both used; SL uses only SL papers. Subjects without levels: both.
 */
export function searchLevels(info, choice) {
  if (!info.levels.length) return ["HL", "SL"];
  const want = choice === "SL" ? ["SL"] : ["HL", "SL"];
  const got = want.filter((l) => info.levels.includes(l));
  return got.length ? got : [...info.levels];
}

/** The question papers for these levels. */
export const papersFor = (lib, info, level) => lib.papers(info.entries, level, { acq: info.acq, lit: info.lit });

/** Paper types of these papers: [{value: "1A", label, years, count, booklet}], in paper order. */
export function paperTypes(papers) {
  const list = [...new Set(papers.map((e) => e.meta.paper || "?"))].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  return list.map((t) => {
    const of = papers.filter((e) => (e.meta.paper || "?") === t);
    const ys = of.map((e) => sessionYear(e.session));
    const withB = of.filter((e) => e.texts);
    const booklet = withB.length ? bookletName(withB.find((e) => /case study|pre-?released/i.test(e.texts.title)) ? { title: "case study" } : withB[0].texts) : null;
    return { value: t, label: t === "?" ? "Other papers" : `Paper ${t}`, years: Math.min(...ys) === Math.max(...ys) ? `${ys[0]}` : `${Math.min(...ys)}–${Math.max(...ys)}`, count: of.length, booklet };
  });
}

export { topicGroups };

/** Has this paper been read on this computer? (Language papers: with their text booklet.) */
export const isRead = (lib, e, acq) => !!lib.extracted(e.slug, acq) && (!acq || !e.texts || !!lib.extracted(e.texts.slug, acq));

// ---------- 2. the search: reads papers (newest, oldest, middle...) until enough questions match
export class Search {
  /** level: ["HL"], ["SL"] or both; types: paper types to use, or null for all. */
  constructor(lib, info, level, types = null) {
    this.lib = lib;
    this.info = info;
    this.level = level;
    let papers = papersFor(lib, info, level);
    if (types?.length) papers = papers.filter((e) => types.includes(e.meta.paper || "?"));
    if (!papers.length) throw new Error(`No ${info.acq ? "" : "English "}${level.join("/")} papers are listed for ${info.subject.name}.`);
    this.papers = papers;
    this.queue = new PaperQueue(papers, sessionKey);
    this.recent = recentIds();
    this.chosen = null;
    this.want = 1;
    this.qs = [];
    this.failed = [];
    this.fetched = 0;
    this.chain = Promise.resolve();
    this.onProgress = null;
    // papers already read on this computer (any year) cost nothing: they are always searched
    this.used = this.queue.take((e) => isRead(lib, e, info.acq));
    // a paper should mix years: keep reading until the matching questions come from at least 5 different years
    this.wantYears = Math.min(5, new Set(papers.map((e) => sessionYear(e.session))).size);
  }

  /** Subtopic codes (or language skills) to match; null for every topic. */
  setChosen(set) {
    this.chosen = set?.size ? set : null;
  }

  // before the current syllabus, paper 3 was the options paper: some options are now core topics (e.g. rigid
  // bodies), others are no longer taught, so a question from one counts only if its main subtopic was chosen
  oldOption(q) {
    const syl = this.info.syllabus;
    return !!syl?.year && q.paper.meta.paper === "3" && sessionYear(q.paper.session) < syl.year;
  }

  shareOf = (q) => (this.chosen ? q.topics.reduce((n, c) => n + (this.chosen.has(c) ? q.share?.[c] || 0 : 0), 0) : 1);

  laneOf = (q) => (this.info.acq ? q.kind : q.topics.find((c) => !this.chosen || this.chosen.has(c)) || q.topics[0] || "?");

  /** Every question (or language item) of these papers, whatever its subtopic. */
  all(list = this.used) {
    return this.info.acq ? this.lib.languageItems(list) : this.lib.questions(list, this.info.syllabus);
  }

  match(list) {
    return this.only(this.all(list));
  }

  /** The questions on these subtopics (the chosen ones), each once: HL and SL papers share many questions. */
  only(qs, chosen = this.chosen) {
    if (this.info.acq) return qs.filter((q) => !chosen || chosen.has(q.kind));
    // a question belongs to the chosen subtopics if its main subtopic is one, or 30% of its marks are
    const share = (q) => q.topics.reduce((n, c) => n + (chosen.has(c) ? q.share?.[c] || 0 : 0), 0);
    const got = chosen ? qs.filter((q) => chosen.has(q.topics[0]) || (!this.oldOption(q) && share(q) >= 0.3)) : qs;
    if (this.level.length < 2) return got;
    const seen = new Set();
    return got.filter((q) => {
      q.key ??= q.text.replace(/\s+/g, " ").slice(0, 400);
      if (seen.has(q.key)) return false;
      seen.add(q.key);
      return true;
    });
  }

  // questions from the last 14 days do not count towards "enough", and multiple choice counts for at most 30%
  freshMarks(qs = this.qs) {
    const f = qs.filter((q) => !this.recent.has(qid(q)));
    return Math.min(marksOf(f.filter((q) => q.mcq)), 0.3 * this.want) + marksOf(f.filter((q) => !q.mcq));
  }

  /** 0..1: how far the search is towards what it wants. */
  progress() {
    return Math.min(1, this.freshMarks() / this.want);
  }

  // every paper type (paper 1, 2, 3...) is searched: at least 2 papers of each before the search may stop
  unseenTypes() {
    const read = new Map();
    for (const e of this.used) read.set(e.meta.paper || "?", (read.get(e.meta.paper || "?") || 0) + 1);
    return new Set(this.queue.queue.map((e) => e.meta.paper || "?").filter((t) => (read.get(t) || 0) < 2));
  }

  yearsOf(qs) {
    return new Set(qs.filter((q) => !this.recent.has(qid(q))).map((q) => sessionYear(q.paper.session))).size;
  }

  /** Read papers until there are `want` fresh marks (chained: calls run one after another). */
  findUntil(want) {
    this.want = want;
    this.chain = this.chain.catch(() => {}).then(async () => {
      this.qs = this.match(this.used);
      let failing = 0; // rounds in a row with nothing read
      while (!this.cancelled && this.queue.size && this.fetched < MAX_FETCH && (this.freshMarks() < this.want || this.unseenTypes().size || (this.chosen && this.yearsOf(this.qs) < this.wantYears))) {
        const unseen = this.unseenTypes();
        const batch = this.queue.next(4, (e) => unseen.has(e.meta.paper || "?"));
        this.fetched += batch.length;
        this.used.push(...batch);
        const res = await this.lib.prepare(batch.flatMap((e) => [e, this.info.acq ? e.texts : null]), () => this.onProgress?.());
        this.failed.push(...res.failed);
        failing = res.failed.length && !res.fetched ? failing + 1 : 0;
        this.qs = this.match(this.used);
        if (this.chosen) {
          const got = new Map();
          for (const q of this.qs) if (!this.recent.has(qid(q))) got.set(q.paper.slug, (got.get(q.paper.slug) || 0) + (q.marks || 1));
          for (const e of batch) this.queue.record(e, got.get(e.slug) || 0);
        }
        this.onProgress?.();
        if (failing === 2) break; // the site is not answering: use what is here instead of trying every paper
      }
      if (this.cancelled) throw new Cancelled();
      if (failing === 2 && !this.qs.length) throw new Error("The past-papers website is not answering. Try again later.");
    });
    return this.chain;
  }

  /**
   * Pick questions for `marks` from what was found, like a mock exam, in paper order.
   * Returns {picked, found, repeats, note}; note says why the total is not what was asked for, or is null.
   */
  pick(marks) {
    const qs = this.qs;
    const unused = qs.filter((q) => !this.recent.has(qid(q)));
    const unusedMarks = marksOf(unused);
    const picked = unusedMarks >= marks
      ? pickAcrossTypes(unused, marks, this.laneOf, this.shareOf)
      : [...unused, ...pickAcrossTypes(qs.filter((q) => this.recent.has(qid(q))), marks - unusedMarks, this.laneOf, this.shareOf)];
    this.sort(picked);
    return { picked, found: marksOf(qs), note: sizeNote(marks, marksOf(qs), marksOf(picked)), repeats: picked.filter((q) => this.recent.has(qid(q))).length };
  }

  /** Like a mock exam: multiple choice, then each paper type in turn (paper 1B, 2, 3...), each in syllabus order. */
  sort(picked) {
    const order = new Map((this.info.syllabus?.themes || []).flatMap((t) => t.subs).map((s, i) => [s.code, i]));
    const lane = this.laneOf;
    return picked.sort((a, b) => b.mcq - a.mcq || typeOf(a).localeCompare(typeOf(b), "en", { numeric: true }) || (order.get(lane(a)) ?? 999) - (order.get(lane(b)) ?? 999) || sessionKey(b.paper.session) - sessionKey(a.paper.session) || String(a.label).localeCompare(String(b.label), "en", { numeric: true }));
  }

  /**
   * Other questions for q's place, best first: same paper type, not already picked; the same subtopic before the
   * others, not used in the last 14 days before used, then marks as close as possible, then newest.
   */
  alternatives(q, picked, max = 12) {
    const taken = new Set(picked.map(qid));
    const lane = this.laneOf(q);
    const rank = (x) => [this.laneOf(x) === lane ? 0 : 1, this.recent.has(qid(x)) ? 1 : 0, Math.abs((x.marks || 1) - (q.marks || 1)), -sessionKey(x.paper.session)];
    return this.qs.filter((x) => !taken.has(qid(x)) && typeOf(x) === typeOf(q))
      .map((x) => ({ x, r: rank(x) }))
      .sort((a, b) => a.r[0] - b.r[0] || a.r[1] - b.r[1] || a.r[2] - b.r[2] || a.r[3] - b.r[3])
      .slice(0, max).map(({ x }) => x);
  }
}

/** Why a paper has fewer or more marks than asked for (null when it is within 10%). */
export function sizeNote(asked, found, total) {
  if (found < asked) return `Only ${found} marks of questions match, so the paper is shorter than ${asked}.`;
  if (Math.abs(total - asked) <= asked * 0.1) return null;
  return `The paper has ${total} marks, not ${asked}: the matching questions are long, and this is the closest they add up to.`;
}

export const marksOf = (qs) => qs.reduce((n, q) => n + (q.marks || 1), 0);

/**
 * The paper's title and file-name parts. picks: [{group, subs}] (whole topics read better than long lists:
 * "Number & Algebra, Vectors" / file "Algebra Vectors"); skills for language acquisition; types or null.
 */
export function describe(info, level, picks, skills = [], types = null) {
  const topicParts = [];
  const fileParts = [];
  for (const { group, subs } of picks) {
    if (subs.length === group.subs.length) {
      topicParts.push(group.title);
      fileParts.push(group.short);
    } else {
      topicParts.push(...subs.map((s) => s.name));
      const plain = subs.filter((s) => !s.curated);
      fileParts.push(...subs.filter((s) => s.curated).map((s) => s.short));
      if (plain.length) fileParts.push(...codeRuns(group.subs.filter((s) => !s.curated).flatMap((s) => s.codes), plain.flatMap((s) => s.codes)));
    }
  }
  if (info.acq) for (const k of skills) topicParts.push(k === "reading" ? "Reading" : "Writing"), fileParts.push(k === "reading" ? "Reading" : "Writing");
  const topicNote = topicParts.length > 6 ? `${topicParts.slice(0, 5).join(", ")} +${topicParts.length - 5}` : topicParts.join(", ");
  const levelName = !info.levels?.length ? "" : level.includes("HL") ? "HL" : level[0];
  const typeNote = types ? types.map((t) => `P${t}`).join(" ") : "";
  if (typeNote) fileParts.unshift(typeNote);
  const title = `${[info.subject.name, levelName].filter(Boolean).join(" ")}${typeNote ? ` · ${types.map((t) => `Paper ${t}`).join(", ")}` : ""}${topicNote ? ` · ${topicNote}` : ""}`;
  return { title, topicParts, fileParts, levelName };
}

/**
 * 3. Assemble the PDF from the picked questions: markschemes, case studies and source booklets are fetched now,
 * only for the papers the questions come from.
 * o: {title, topicParts, fileParts, levelName, minutes, outDir, answerKey, space ("lines"|"none"), spacePer, file?}
 * Returns {list, outs, total, where} (where: see compose.js build()).
 */
export async function assemble(search, picked, o, { onProgress = () => {}, onWarn = () => {}, onStage: stage = () => {} } = {}) {
  // each stage starts only if the build was not cancelled meanwhile
  const onStage = (m) => {
    if (search.cancelled) throw new Cancelled();
    stage(m);
  };
  const { lib, info, level } = search;
  const acq = info.acq;
  const syllabus = info.syllabus;
  const { answerKey, space } = o;
  const total = picked.reduce((n, q) => n + (q.marks || 0), 0);
  const used = [...new Map(picked.map((q) => [q.paper.slug, q.paper])).values()];
  const docs = [...new Set(picked.flatMap((q) => q.regions.map((r) => r.doc || q.paper.slug)))];
  const steps = (answerKey === "none" ? 0 : used.length) + docs.length + 1;
  let done = 0;
  const tick = () => onProgress(++done / steps);
  if (answerKey !== "none") {
    onStage("Getting markschemes");
    await lib.prepare(used.map((pp) => pp.ms), tick);
    done = used.length; // cached markschemes did not tick
    const fresh = new Map((acq ? lib.languageItems(used) : lib.questions(used, syllabus)).map((q) => [q.id, q]));
    for (const q of picked) Object.assign(q, { answer: fresh.get(q.id)?.answer || [], answerHeader: fresh.get(q.id)?.answerHeader || null });
  }
  // every PDF the paper is cut from, fetched once (two at a time); opened once for the layout checks
  onStage("Getting papers");
  const files = new Map();
  await Promise.all([0, 1].map(async () => {
    for (let d; (d = docs.find((x) => !files.has(x))); ) {
      files.set(d, null);
      files.set(d, await lib.pdf(d));
      tick();
    }
  }));
  const opened = new Map();
  const pagesOf = (file) => opened.get(file) || opened.set(file, new Pages(openPdf(fs.readFileSync(file)))).get(file);
  // what a paper's questions are about, printed before them: a case study or sources printed in the paper
  // before question 1 (Business management from 2024), else the paper's separate case study / source booklet
  const inserts = new Map(); // paper slug -> {name, regions}
  let table = null; // a periodic table, from the first paper that prints one
  if (!acq) {
    for (const pp of used) {
      const first = Math.min(...(lib.extracted(pp.slug)?.questions || []).map((q) => q.regions[0]?.page ?? Infinity));
      if (!(first > 1 && first < Infinity)) continue;
      const pg = pagesOf(files.get(pp.slug));
      const regs = contentRegions(pg, { fromPage: 1 }).filter((r) => r.page < first);
      const before = regs.map((r) => pg.textIn(r.page, r.y0, r.y1)).join("\n");
      if (before.length < 600) continue;
      // Chemistry: the periodic table printed before question 1 is needed once, after all the questions
      if (isPeriodicTable(before)) {
        table ||= regs.map((r) => ({ ...r, file: files.get(pp.slug) }));
        continue;
      }
      inserts.set(pp.slug, { name: pp.texts ? "case study" : "source material", regions: regs.map((r) => ({ ...r, file: files.get(pp.slug) })) });
    }
    const booklets = used.filter((pp) => pp.texts && !inserts.has(pp.slug));
    if (booklets.length) {
      onStage("Getting case studies and source booklets");
      const res = await lib.prepare(booklets.map((pp) => pp.texts));
      if (res.failed.length) onWarn(`${res.failed.length} booklet${res.failed.length > 1 ? "s" : ""} could not be read (${res.failed[0].title}: ${res.failed[0].error})`);
      for (const pp of booklets) {
        const regs = lib.extracted(pp.texts.slug, true)?.content || [];
        if (!regs.length) continue;
        const file = await lib.pdf(pp.texts.slug);
        inserts.set(pp.slug, { name: bookletName(pp.texts), regions: regs.map((r) => ({ ...r, file })) });
      }
    }
    // a paper's questions stay together (in question order) after what they are about
    const firstAt = new Map();
    picked.forEach((q, i) => inserts.has(q.paper.slug) && !firstAt.has(q.paper.slug) && firstAt.set(q.paper.slug, i));
    const idx = new Map(picked.map((q, i) => [q, i]));
    const rank = (q) => (inserts.has(q.paper.slug) ? firstAt.get(q.paper.slug) : idx.get(q));
    picked.sort((a, b) => rank(a) - rank(b) || (inserts.has(a.paper.slug) && a.paper.slug === b.paper.slug ? String(a.label).localeCompare(String(b.label), "en", { numeric: true }) : idx.get(a) - idx.get(b)));
  }
  onStage("Building the paper");
  const list = [];
  const inserted = new Set();
  for (const q of picked) {
    const ins = inserts.get(q.paper.slug);
    if (ins && !inserted.has(q.paper.slug)) {
      inserted.add(q.paper.slug);
      list.push({ insert: true, label: `${ins.name[0].toUpperCase()}${ins.name.slice(1)} · ${shortRef(q.paper, level.length > 1)}`, paperSlug: q.paper.slug, marks: null, mcq: false, lined: true, lines: 0,
        regions: ins.regions, answer: [], answerHeader: null, source: q.paper });
    }
    const msFile = q.answer.length ? await lib.pdf(q.answer[0].doc || q.paper.ms.slug) : null;
    const file = files.get(q.paper.slug) || (await lib.pdf(q.paper.slug));
    // page furniture some papers print inside a question's area ("Do not write solutions on this page.")
    const regions = q.regions
      .filter((r) => acq || !FURNITURE.test(pagesOf(file).textIn(r.page, r.y0, r.y1)))
      .map((r) => ({ ...r, file: files.get(r.doc || q.paper.slug) }));
    const lined = q.lined || (space !== "none" && !acq && hasAnswerSpace(pagesOf(file), q.regions));
    const lane = search.laneOf(q);
    const label = acq ? `${shortRef(q.paper, level.length > 1)} · ${q.label}` : `${shortRef(q.paper, level.length > 1)} Q${q.label}${lane !== "?" ? ` · ${lane}` : ""}`;
    const item = {
      label,
      marks: q.marks,
      mcq: q.mcq,
      lined,
      lines: q.lines || 0,
      regions,
      answer: q.answer.map((r) => ({ ...r, file: msFile })),
      answerHeader: q.answerHeader ? { ...q.answerHeader, file: msFile } : null,
      source: q.paper,
      question: q,
    };
    const parted = space !== "none" && !acq ? withParts(item, pagesOf(file), o.spacePer) : item;
    list.push(acq ? parted : compactItem(parted, pagesOf));
  }
  if (table) list.push({ insert: true, label: "Periodic table", marks: null, mcq: false, lined: true, lines: 0, regions: table, answer: [], answerHeader: null, source: null });
  tick();
  // question numbers (booklets are not numbered); a booklet says which questions it is for
  let num = 0;
  for (const it of list) if (!it.insert) it.num = ++num;
  for (const it of list.filter((x) => x.insert)) {
    const ns = list.filter((x) => !x.insert && x.source.slug === it.paperSlug).map((x) => x.num);
    if (ns.length) it.label += ` · for Q${ns.length > 1 && ns.at(-1) - ns[0] === ns.length - 1 ? `${ns[0]}–Q${ns.at(-1)}` : ns.join(", Q")}`;
  }
  const sources = used.map((pp) => ({
    title: pp.title,
    session: pp.session,
    paperUrl: `${BASE}/documents/${pp.slug}`,
    msUrl: pp.ms ? `${BASE}/documents/${pp.ms.slug}` : null,
    textsUrl: pp.texts ? `${BASE}/documents/${pp.texts.slug}` : null,
    textsLabel: pp.texts ? bookletName(pp.texts) : null,
    questions: list.filter((it) => !it.insert && it.source === pp).map((it) => it.num),
  }));
  const outs = await build(list, {
    title: o.title,
    file: o.file || paperFileName(info.subject.name, o.levelName, o.fileParts, total),
    header: [`${total} marks · ${o.minutes} min · ${list.filter((it) => !it.insert).length} ${acq ? "items" : "questions"} · ${new Date().toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`, search.chosen && !acq ? `Topics: ${o.topicParts.join(", ")}` : ""],
    outDir: o.outDir,
    answerKey,
    space,
    sources,
  });
  return { list, outs, total, where: outs.where };
}

/**
 * Writing space for a PDF of one's own (IB papers, worksheets, any numbered list): marks given → a box of dotted
 * lines, 2 per mark; no marks → plain empty space; multiple choice or its own answer lines → nothing.
 * Saved as "<name> (lines).pdf" in outDir (default: next to the original). Returns {out, questions, marked} or
 * null when no numbered questions were found.
 */
export async function addWritingSpace(file, { outDir = path.dirname(file), name = path.basename(file).replace(/\.pdf$/i, ""), spacePer = "part" } = {}) {
  const pages = new Pages(openPdf(fs.readFileSync(file)));
  // IB-style papers first; any other numbered document (worksheets, Google Docs lists) with the loose reader
  let qs = findQuestions(pages);
  const loose = findQuestions(pages, { loose: true });
  if (loose.length > qs.length) qs = loose;
  if (!qs.length) return null;
  const items = qs.map((q) => {
    const mcq = !q.marks && /(^|\n)\s*\(?[Aa][.)]?\s[\s\S]*\n\s*\(?[Bb][.)]?\s[\s\S]*\n\s*\(?[Cc][.)]?\s/.test(q.text);
    const lined = hasAnswerSpace(pages, q.regions);
    return withParts({
      label: "",
      marks: q.marks,
      mcq,
      lined,
      blank: !q.marks && !mcq && !lined ? 110 : 0,
      regions: q.regions.map((r) => ({ ...r, file })),
      answer: [],
    }, pages, spacePer);
  });
  if (qs.preface) items.unshift({ label: "", marks: null, noSpace: true, regions: qs.preface.map((r) => ({ ...r, file })), answer: [] });
  const [out] = await build(items, { title: name, file: `${name} (lines)`, outDir, answerKey: "none", space: "lines", cover: false, captions: false });
  return { out, questions: qs.length, marked: qs.filter((q) => q.marks).length };
}

/** Delete cached PDFs, extracted questions, topic lists and the 14-day question history. */
export function clearAllCaches(lib) {
  lib.clearCache();
  lib.tagSets.clear();
  for (const d of ["docs", "subjects", "syllabus", "guides", "tags"]) fs.rmSync(path.join(dataDir(), "index", d), { recursive: true, force: true });
  fs.rmSync(path.join(dataDir(), "index", "subjects.json"), { force: true });
  fs.rmSync(recentFile(), { force: true });
}

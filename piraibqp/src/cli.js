// piraibqp: a step-by-step prompt flow, keyboard only.
// subject → level → topics/subtopics → years → papers → how many → answer key / space → folder → PDF
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as p from "@clack/prompts";
import { build } from "./compose.js";
import { contentRegions } from "./extract/language.js";
import { findQuestions } from "./extract/paper.js";
import { openPdf, Pages } from "./pdf.js";
import { Library, sessionKey, sessionYear } from "./library.js";
import { CACHE_LIMITS, dataDir, PKG_DIR, readJSON, saveSettings, settings, sub, writeJSON } from "./paths.js";
import { BASE, FALLBACK, SiteError } from "./site.js";
import { PaperQueue } from "./search.js";
import { hasAnswerSpace, partsOf } from "./space.js";
import { topicGroups } from "./topics.js";
import { applyUpdate, canSelfUpdate, checkForUpdate, manualHint, snooze } from "./update.js";

const VERSION = readJSON(path.join(PKG_DIR, "package.json"), {}).version;
const dim = (s) => `\x1b[2m${s}\x1b[22m`;
const bold = (s) => `\x1b[1m${s}\x1b[22m`;
const cyan = (s) => `\x1b[36m${s}\x1b[39m`;

function ask(value) {
  if (p.isCancel(value)) {
    p.cancel("Cancelled.");
    process.exit(0);
  }
  return value;
}

let current = null; // the spinner/progress bar on screen, for browser-download messages

async function step(label, fn, done) {
  const s = p.spinner();
  current = s;
  s.start(label);
  try {
    const r = await fn(s);
    s.stop(typeof done === "function" ? done(r) : done || label);
    return r;
  } catch (e) {
    s.error(label);
    throw e;
  }
}

/** "N25 P1B TZ1" (+ " HL" when both levels are in the paper). */
const shortRef = (e, withLevel) =>
  [`${e.session.startsWith("Nov") ? "N" : "M"}${e.session.slice(-2)}`, `P${e.meta.paper || "?"}`, e.meta.tz, withLevel ? e.meta.level : null].filter(Boolean).join(" ");

const MAX_MARKS = 150;
/** "case study", "source booklet", "text booklet"... from a booklet's title. */
const bookletName = (e) =>
  (e.title.match(/case study|pre-?released? statement|resources? booklet|source booklet|text booklet/i)?.[0] || "booklet").toLowerCase().replace("resources", "resource");
const ver = () => dim(`piraibqp v${VERSION}`);
/** Every run ends with the version, so it is on screen however far the menus scrolled. */
const outro = (s = "") => p.outro(`${s}${s ? "   " : ""}${ver()}`);
const green = (s) => `\x1b[32m${s}\x1b[39m`;
/** "Finding questions  ━━━━━━━━━━━━━━━━━━━━━━━━  42%" with a green bar. */
function progressLine(label, frac) {
  const f = Math.max(0, Math.min(1, frac || 0));
  const n = 24;
  const k = Math.round(f * n);
  return `${label}  ${green("━".repeat(k))}${dim("━".repeat(n - k))} ${String(Math.round(f * 100)).padStart(3)}%`;
}

const SUBJECT_CODES = {
  biology: "BIO", chemistry: "CHEM", physics: "PHYS", "mathematics analysis and approaches": "MAA",
  "mathematics applications and interpretation": "MAI", economics: "ECON", "environmental systems and societies": "ESS",
  psychology: "PSYCH", "computer science": "CS", "business management": "BM", geography: "GEOG", history: "HIST",
  "sports exercise and health science": "SEHS", "design technology": "DT", "global politics": "GP", philosophy: "PHIL",
  "social and cultural anthropology": "SCA", "english a literature": "ENG LIT", "english a language and literature": "ENG LL",
};
const subjectCode = (name) => SUBJECT_CODES[name.toLowerCase().replace(/[^a-z]+/g, " ").trim()] || name;

/** Consecutive selected codes as ranges: ["1.2","1.3","1.4","1.7"] -> ["1.2-1.4","1.7"] (prefixes like "SL " dropped). */
function codeRuns(all, got) {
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
function paperFileName(subject, level, parts, marks) {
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
function pickByMarks(qs, target, laneOf = (q) => q.topics[0] || "?", fit = () => 1) {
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

/** "Paper 1", "Paper 2"... a question's paper type ("1A"/"1B" are both paper 1 parts but kept apart). */
const typeOf = (q) => (q.mcq ? "MCQ" : `P${q.paper.meta.paper || "?"}`);

/**
 * Pick across every paper type that has matching questions, like a mock exam: multiple choice is about 30% of
 * the marks (old papers have many one-mark questions, which would otherwise fill the paper), the rest is shared
 * evenly between the written paper types (paper 1B, 2, 3...), and marks a type cannot fill go to the others.
 */
function pickAcrossTypes(qs, target, laneOf, fit) {
  const marks = (l) => l.reduce((n, q) => n + (q.marks || 1), 0);
  const groups = new Map();
  for (const q of qs) {
    const t = typeOf(q);
    if (!groups.has(t)) groups.set(t, []);
    groups.get(t).push(q);
  }
  if (groups.size < 2) return pickByMarks(qs, target, laneOf, fit);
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
  return out;
}

function openFile(file) {
  // no shell involved: the path is passed as a single argument
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer.exe" : "xdg-open";
  const child = spawn(cmd, [file], { detached: true, stdio: "ignore" });
  child.on("error", () => p.log.warn(`Could not open it automatically: ${file}`));
  child.unref();
}

const home = os.homedir();
const tilde = (d) => (d.startsWith(home) ? `~${d.slice(home.length)}` : d);
const untilde = (d) => path.resolve(d.trim().replace(/^~(?=$|[\\/])/, home));

// ---------- questions used in the last 14 days are not picked again (unless there are not enough others)
const RECENT_MS = 14 * 24 * 60 * 60 * 1000; // 14 days
const recentFile = () => sub("index", "recent.json");
function recentIds() {
  const now = Date.now();
  const all = readJSON(recentFile(), {});
  return new Set(Object.entries(all).filter(([, t]) => now - t < RECENT_MS).map(([k]) => k));
}
function rememberUsed(ids) {
  const now = Date.now();
  const all = Object.fromEntries(Object.entries(readJSON(recentFile(), {})).filter(([, t]) => now - t < RECENT_MS));
  for (const id of ids) all[id] = now;
  writeJSON(recentFile(), all);
}
const qid = (q) => q.id || `${q.paper.slug}#${q.label}`;

/** On every start: is there a newer release on GitHub? Offer to update. Returns true if the app should exit. */
async function offerUpdate({ force = false } = {}) {
  const info = await checkForUpdate(VERSION, { force });
  if (!info) {
    if (force) p.log.success(`piraibqp ${VERSION} is the newest version.`);
    return false;
  }
  p.note(`${bold(`piraibqp ${info.version}`)} is available (you have ${VERSION}).${info.notes ? `\n\n${dim(info.notes)}` : ""}`, "Update");
  if (!canSelfUpdate()) {
    p.log.info(manualHint(info));
    return false;
  }
  const yes = await p.confirm({ message: `Update to ${info.version} now?`, initialValue: true });
  if (yes !== true) {
    snooze(info.version);
    return false;
  }
  const s = p.spinner();
  s.start(progressLine("Updating", 0));
  try {
    const msg = await applyUpdate(info, (f) => s.message(progressLine("Updating", f)));
    s.stop(msg);
    outro("Start piraibqp again to use the new version.");
    return true;
  } catch (e) {
    s.error(`Update failed: ${String(e.message || e).split("\n")[0]}`);
    if (e.changed) return true; // the files on disk may be half updated: do not carry on with them
    p.log.info(manualHint(info));
    return false;
  }
}

/** 0.4 and older used a downloaded headless Chrome; it is no longer needed. */
async function removeOldBrowser() {
  const { oldBrowserDir } = await import("./uninstall.js");
  const dir = oldBrowserDir();
  try {
    fs.rmSync(path.join(dir, "chrome-headless-shell"), { recursive: true, force: true });
    fs.rmdirSync(dir); // only if now empty
  } catch {}
}

async function main_menu() {
  console.log();
  p.intro(`${bold(" piraibqp ")} ${dim(`v${VERSION}`)}`);
  await removeOldBrowser();
  if (await offerUpdate()) return;
  p.log.message(`Hello! Build a practice paper from real IB past-paper questions, or add writing space to your own PDFs.\n${dim("↑↓ move · enter confirm · ? settings · ctrl+c quit")}`);
  for (;;) {
    // "?" opens the settings from the menu
    const ac = new AbortController();
    const onKey = (ch) => ch === "?" && ac.abort();
    process.stdin.on("keypress", onKey);
    let choice;
    try {
      choice = await p.select({
        message: `What would you like to do?  ${ver()}`,
        signal: ac.signal,
        options: [
          { value: "build", label: "Build a practice paper", hint: "real past-paper questions + answer key" },
          { value: "space", label: "Add writing space to PDFs", hint: "your own question papers" },
          { value: "settings", label: "Settings", hint: "?" },
        ],
      });
    } finally {
      process.stdin.off("keypress", onKey);
    }
    if (ac.signal.aborted || choice === "settings") {
      await settingsMenu();
      continue;
    }
    ask(choice);
    return choice === "build" ? flow() : spaceFlow();
  }
}

async function settingsMenu() {
  for (;;) {
    const cfg = settings();
    const lib = new Library();
    const c = lib.cacheInfo();
    const key = { appended: "after the questions", separate: "separate PDF", none: "off" };
    const pick = await p.select({
      message: `Settings  ${ver()}`,
      options: [
        { value: "outDir", label: "Save papers to", hint: tilde(cfg.outDir) },
        { value: "writingSpace", label: "Writing space", hint: !cfg.writingSpace ? "off" : cfg.spacePer === "part" ? "after each part · 2 lines per mark" : "after each whole question · 2 lines per mark" },
        { value: "answerKey", label: "Answer key", hint: key[cfg.answerKey] },
        { value: "checkUpdates", label: "Check for updates", hint: "checks now · also checked every start" },
        { value: "cacheLimit", label: "Keep downloaded papers", hint: `up to ${cfg.cacheLimitMB} MB · ${c.mb.toFixed(0)} MB used` },
        { value: "clear", label: "Clear cache", hint: `${c.files} PDFs, ${c.mb.toFixed(0)} MB, and saved topic lists` },
        { value: "uninstall", label: "Uninstall piraibqp", hint: "asks first; your papers are kept" },
        { value: "back", label: "Back" },
      ],
    });
    if (p.isCancel(pick) || pick === "back") return;
    if (pick === "outDir") {
      const v = await p.text({ message: "Save papers to", initialValue: tilde(cfg.outDir), validate: (x) => (x?.trim() ? undefined : "Give a folder") });
      if (!p.isCancel(v)) saveSettings({ outDir: untilde(v) });
    } else if (pick === "uninstall") {
      if (await uninstall()) process.exit(0);
    } else if (pick === "checkUpdates") {
      if (await offerUpdate({ force: true })) process.exit(0);
    } else if (pick === "writingSpace") {
      const v = await p.select({
        message: "Writing space",
        initialValue: !cfg.writingSpace ? "off" : cfg.spacePer,
        options: [
          { value: "part", label: "After each part", hint: "(a), (b)(i)... each get lines for their marks" },
          { value: "question", label: "After the whole question", hint: "one box of lines at the end" },
          { value: "off", label: "Off" },
        ],
      });
      if (!p.isCancel(v)) saveSettings(v === "off" ? { writingSpace: false } : { writingSpace: true, spacePer: v });
    } else if (pick === "cacheLimit") {
      const v = await p.select({
        message: "Keep downloaded papers up to",
        initialValue: cfg.cacheLimitMB,
        options: CACHE_LIMITS.map((mb) => ({ value: mb, label: mb >= 1000 ? `${mb / 1000} GB` : `${mb} MB`, hint: mb === 500 ? "default" : undefined })),
      });
      if (!p.isCancel(v)) {
        saveSettings({ cacheLimitMB: v });
        lib.trimCache(new Set());
      }
    } else if (pick === "answerKey") {
      const v = await p.select({ message: "Answer key", initialValue: cfg.answerKey, options: Object.entries(key).map(([value, label]) => ({ value, label })) });
      if (!p.isCancel(v)) saveSettings({ answerKey: v });
    } else if (pick === "clear") {
      const ok = await p.confirm({ message: "Delete cached PDFs, extracted questions and topic lists? They are downloaded again when needed.", initialValue: false });
      if (ok === true) {
        lib.clearCache();
        for (const d of ["docs", "subjects", "syllabus", "guides", "tags"]) fs.rmSync(path.join(dataDir(), "index", d), { recursive: true, force: true });
        fs.rmSync(path.join(dataDir(), "index", "subjects.json"), { force: true });
        fs.rmSync(recentFile(), { force: true });
        p.log.success("Cache cleared.");
      }
    }
  }
}

const FURNITURE = /^\s*(Do not write solutions on this page\.?|Please do not write on this page\.?)\s*$/i;

/** Writing space after each marked part: the question's regions cut at its parts, with the marks of each. */
function withParts(item, pages, per) {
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

/** Paths typed or dragged into the terminal: quoted, backslash-escaped, several per line. */
function parsePaths(input) {
  const out = [];
  const re = /"([^"]+)"|'([^']+)'|((?:\\.|[^\s])+)/g;
  for (const m of input.matchAll(re)) out.push((m[1] ?? m[2] ?? m[3].replace(/\\(.)/g, "$1")).trim());
  return out.filter(Boolean).map(untilde);
}

async function spaceFlow() {
  const raw = ask(await p.text({
    message: "PDF file(s) or a folder",
    placeholder: "drag files or a folder here, then press enter",
    validate: (v) => {
      const ps = parsePaths(v || "");
      if (!ps.length) return "Give a PDF or a folder";
      const bad = ps.find((x) => !fs.existsSync(x));
      return bad ? `Not found: ${bad}` : undefined;
    },
  }));
  let files = [];
  for (const x of parsePaths(raw)) {
    if (fs.statSync(x).isDirectory()) {
      const pdfs = fs.readdirSync(x).filter((f) => f.toLowerCase().endsWith(".pdf")).sort();
      if (!pdfs.length) p.log.warn(`No PDFs in ${tilde(x)}`);
      else if (pdfs.length === 1) files.push(path.join(x, pdfs[0]));
      else
        files.push(...ask(await p.multiselect({
          message: `PDFs in ${tilde(x)}`,
          options: pdfs.map((f) => ({ value: path.join(x, f), label: f })),
          initialValues: pdfs.map((f) => path.join(x, f)),
          maxItems: 14,
          required: true,
        })));
    } else if (x.toLowerCase().endsWith(".pdf")) files.push(x);
    else p.log.warn(`Not a PDF, skipped: ${tilde(x)}`);
  }
  if (!files.length) return outro("Nothing to do.");
  const made = [];
  const s = p.spinner();
  s.start("Adding writing space");
  for (const [i, file] of files.entries()) {
    s.message(`Adding writing space  ${dim(`${i + 1}/${files.length} · ${path.basename(file)}`)}`);
    try {
      const pages = new Pages(openPdf(fs.readFileSync(file)));
      // IB-style papers first; any other numbered document (worksheets, Google Docs lists) with the loose reader
      let qs = findQuestions(pages);
      const loose = findQuestions(pages, { loose: true });
      if (loose.length > qs.length) qs = loose;
      if (!qs.length) {
        p.log.warn(`${path.basename(file)}: no numbered questions found ("1.", "1)", "Q1"), skipped.`);
        continue;
      }
      // marks given: 2 dotted lines per mark; no marks: plain empty space; multiple choice / own lines: nothing
      const per = settings().spacePer;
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
        }, pages, per);
      });
      if (qs.preface) items.unshift({ label: "", marks: null, noSpace: true, regions: qs.preface.map((r) => ({ ...r, file })), answer: [] });
      const name = path.basename(file).replace(/\.pdf$/i, "");
      const [out] = await build(items, { title: name, file: `${name} (lines)`, outDir: path.dirname(file), answerKey: "none", space: "lines", cover: false, captions: false });
      made.push(out);
    } catch (e) {
      p.log.warn(`${path.basename(file)}: ${String(e.message || e).split("\n")[0]}`);
    }
  }
  s.stop(`Added writing space to ${made.length} of ${files.length} PDF${files.length > 1 ? "s" : ""}`);
  if (!made.length) return outro("Nothing was made.");
  p.note(made.map((f) => cyan(f)).join("\n"), "Saved next to the originals");
  if (ask(await p.confirm({ message: made.length > 1 ? "Open the first one now?" : "Open it now?", initialValue: true }))) openFile(made[0]);
  outro("Good luck!");
}

async function flow() {
  const cfg = settings();
  const lib = new Library();
  try {
    // 1. subject
    const subjects = await step("Loading subjects", () => lib.subjects(), (l) => `${l.length} subjects`);
    const subject = ask(await p.autocomplete({
      message: "Subject",
      placeholder: "start typing, e.g. bio",
      maxItems: 10,
      options: subjects.map((s) => ({ value: s, label: s.name, hint: s.acq ? "language acquisition" : undefined })),
      initialValue: subjects.find((s) => s.slug === cfg.subject),
    }));
    const acq = !!subject.acq;

    // 2. the subject's papers and, for most subjects, its topics from the latest guide
    const [entries, syllabus] = await step(`Indexing ${subject.name}`, async (s) => {
      const e = await lib.listing(subject);
      if (acq) return [e, null];
      s.message(`Reading the latest ${subject.name} guide`);
      let syl = null;
      try {
        syl = await lib.syllabus(subject, { maxYear: Math.max(0, ...e.map((x) => sessionYear(x.session))) });
      } catch (err) {
        if (err instanceof SiteError) throw err;
      }
      return [e, syl];
    }, ([e, syl]) => `${subject.name}: ${e.length} ${acq ? "" : "English "}documents${syl ? ` · syllabus from ${syl.guide.replace(/\.pdf$/i, "")}` : ""}`);
    lib.useTags(subject, syllabus);

    // 3. level (asked only when the subject has both)
    const levels = ["HL", "SL"].filter((l) => entries.some((e) => e.meta.level === l));
    let level;
    if (levels.length < 2) {
      level = levels.length ? levels : ["HL", "SL"];
      if (levels.length) p.log.info(`Level: ${levels[0]} ${dim(`(${subject.name} has only ${levels[0]} papers)`)}`);
    } else
      level = ask(await p.select({
        message: "Level",
        options: [
          { value: ["HL"], label: "HL" },
          { value: ["SL"], label: "SL" },
          { value: ["HL", "SL"], label: "SL + HL" },
        ],
        initialValue: undefined,
      }));
    const hlOnlyOk = level.includes("HL");

    // 4. papers of every year the site has; the search reads only as many as it needs (see search.js)
    let papers = lib.papers(entries, level, { acq, lit: /^English A/i.test(subject.name) });
    // paper types: all of them, or just some (asked when there is more than one; language subjects choose skills)
    const typeList = [...new Set(papers.map((e) => e.meta.paper || "?"))].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
    let paperTypes = null;
    if (!acq && typeList.length > 1) {
      const yearsOfType = (t) => {
        const ys = papers.filter((e) => (e.meta.paper || "?") === t).map((e) => sessionYear(e.session));
        return Math.min(...ys) === Math.max(...ys) ? `${ys[0]}` : `${Math.min(...ys)}–${Math.max(...ys)}`;
      };
      const pick = ask(await p.multiselect({
        message: `Paper types  ${dim("(space to toggle, enter to confirm)")}`,
        options: typeList.map((t) => {
          const list = papers.filter((e) => (e.meta.paper || "?") === t);
          const withB = list.filter((e) => e.texts);
          const extra = withB.length ? ` · with ${bookletName((withB.find((e) => /case study|pre-?released/i.test(e.texts.title)) ? { title: "case study" } : withB[0].texts))}` : "";
          return { value: t, label: t === "?" ? "Other papers" : `Paper ${t}`, hint: `${yearsOfType(t)} · ${list.length} papers${extra}` };
        }),
        initialValues: typeList,
        required: true,
      }));
      if (pick.length < typeList.length) {
        paperTypes = pick;
        papers = papers.filter((e) => pick.includes(e.meta.paper || "?"));
      }
    }
    // before the current syllabus, paper 3 was the options paper: some options are now core topics (e.g. rigid
    // bodies), others are no longer taught, so a question from one counts only if its main subtopic was chosen
    const oldOption = (q) => !!syllabus?.year && q.paper.meta.paper === "3" && sessionYear(q.paper.session) < syllabus.year;
    if (!papers.length) throw new Error(`No ${acq ? "" : "English "}${level.join("/")} papers are listed for ${subject.name}.`);
    const queue = new PaperQueue(papers, sessionKey);

    // questions are looked for in the background from here on (the newest session first), while the
    // remaining choices are made; matching is redone when the topics are known
    let chosen = null;
    const shareOf = (q) => (chosen ? q.topics.reduce((n, c) => n + (chosen.has(c) ? q.share?.[c] || 0 : 0), 0) : 1);
    const match = (list) => {
      if (acq) return lib.languageItems(list).filter((q) => !chosen || chosen.has(q.kind));
      let qs = lib.questions(list, syllabus);
      // a question belongs to the chosen subtopics if its main subtopic is one, or 30% of its marks are
      if (chosen) qs = qs.filter((q) => chosen.has(q.topics[0]) || (!oldOption(q) && shareOf(q) >= 0.3));
      if (level.length > 1) {
        const seen = new Set();
        qs = qs.filter((q) => {
          const k = q.text.replace(/\s+/g, " ").slice(0, 400);
          if (seen.has(k)) return false;
          seen.add(k);
          return true;
        });
      }
      return qs;
    };
    const marksOf = (qs) => qs.reduce((n, q) => n + (q.marks || 1), 0);
    // questions from the last 14 days do not count towards "enough": older sessions are searched first
    const recent = recentIds();
    // and multiple choice counts for at most 30% of the target (a paper needs written questions too)
    const freshMarks = (qs) => {
      const f = qs.filter((q) => !recent.has(qid(q)));
      return Math.min(marksOf(f.filter((q) => q.mcq)), 0.3 * finder.want) + marksOf(f.filter((q) => !q.mcq));
    };
    // papers already read on this computer (any year) cost nothing: they are always searched
    // (other subjects' case study / source booklets are fetched only for the papers the picked questions come from)
    const ready = (e) => !!lib.extracted(e.slug, acq) && (!acq || !e.texts || !!lib.extracted(e.texts.slug, acq));
    const finder = { used: queue.take(ready), qs: [], failed: [], fetched: 0, want: 1, chain: Promise.resolve(), error: null, onProgress: null };
    const MAX_FETCH = 60; // new papers per build at most: about a minute of downloads
    // a paper should mix years: keep reading until the matching questions come from at least 5 different years
    const wantYears = Math.min(5, new Set(papers.map((e) => sessionYear(e.session))).size);
    // every paper type (paper 1, 2, 3...) is searched: at least 2 papers of each before the search may stop
    const unseenTypes = () => {
      const read = new Map();
      for (const e of finder.used) read.set(e.meta.paper || "?", (read.get(e.meta.paper || "?") || 0) + 1);
      return new Set(queue.queue.map((e) => e.meta.paper || "?").filter((t) => (read.get(t) || 0) < 2));
    };
    const yearsOf = (qs) => new Set(qs.filter((q) => !recent.has(qid(q))).map((q) => sessionYear(q.paper.session))).size;
    const findUntil = (want) => {
      finder.want = want;
      finder.chain = finder.chain.catch(() => {}).then(async () => {
        finder.qs = match(finder.used);
        while (queue.size && finder.fetched < MAX_FETCH && (freshMarks(finder.qs) < finder.want || (chosen && (yearsOf(finder.qs) < wantYears || unseenTypes().size)))) {
          const unseen = chosen ? unseenTypes() : new Set();
          const batch = queue.next(4, (e) => unseen.has(e.meta.paper || "?"));
          finder.fetched += batch.length;
          finder.used.push(...batch);
          const res = await lib.prepare(batch.flatMap((e) => [e, acq ? e.texts : null]), () => finder.onProgress?.());
          finder.failed.push(...res.failed);
          finder.qs = match(finder.used);
          if (chosen) {
            const got = new Map();
            for (const q of finder.qs) if (!recent.has(qid(q))) got.set(q.paper.slug, (got.get(q.paper.slug) || 0) + (q.marks || 1));
            for (const e of batch) queue.record(e, got.get(e.slug) || 0);
          }
          finder.onProgress?.();
        }
      });
      return finder.chain;
    };
    const wantFor = (m) => Math.max(m * 2, m + 20); // enough to choose from and spread over topics
    findUntil(wantFor(cfg.marks || 40)).catch((e) => (finder.error = e)); // with no topics yet: a first few papers

    // 5. topics first (a short list); subtopics only if the user wants to narrow down.
    // Language acquisition: by skill (texts are not tagged by theme)
    const groups = acq ? [] : topicGroups(subject.name, syllabus, hlOnlyOk);
    let picks = []; // [{group, subs: [chosen subs]}] for the title and file name
    let skills = [];
    if (acq) {
      skills = ask(await p.multiselect({
        message: `Practise  ${dim("(space to select, enter to confirm)")}`,
        options: [
          { value: "reading", label: "Reading", hint: "a text from the text booklet with its questions; answer on the paper" },
          { value: "writing", label: "Writing", hint: "a writing paper: choose one task, with lined space" },
        ],
        initialValues: ["reading"],
        required: true,
      }));
      chosen = new Set(skills);
      p.log.message(dim("Listening papers are left out: the site has no audio for them."));
    } else if (groups.length) {
      const sel = ask(await p.multiselect({
        message: `Topics  ${dim("(space to select, enter to confirm)")}`,
        options: groups.map((g, i) => ({ value: i, label: `${g.name}  ${dim(`· ${g.subs.length} subtopics`)}` })),
        required: true,
        maxItems: 12,
      })).map((i) => groups[i]);
      const how = ask(await p.select({
        message: "Subtopics",
        options: [
          { value: "all", label: `All subtopics${sel.length > 1 ? " of these topics" : ""}`, hint: `${sel.reduce((n, g) => n + g.subs.length, 0)} subtopics` },
          { value: "pick", label: "Let me choose subtopics" },
        ],
      }));
      if (how === "all") picks = sel.map((g) => ({ group: g, subs: g.subs }));
      else {
        const opts = {};
        for (const [gi, g] of sel.entries())
          opts[g.name] = g.subs.map((s, si) => ({ value: `${gi}:${si}`, label: s.label, hint: s.hl && level.length > 1 ? "HL only" : undefined }));
        const got = new Set(ask(await p.groupMultiselect({
          message: `Subtopics  ${dim("(space to select; a topic's name selects all of it)")}`,
          options: opts,
          maxItems: 14,
          required: true,
        })));
        picks = sel.map((g, gi) => ({ group: g, subs: g.subs.filter((_, si) => got.has(`${gi}:${si}`)) })).filter((x) => x.subs.length);
      }
      chosen = new Set(picks.flatMap((x) => x.subs.flatMap((s) => s.codes)));
    } else {
      p.log.warn(`No topic list could be read from the ${subject.name} guide, so questions are not filtered by topic.`);
    }
    findUntil(wantFor(cfg.marks || 40)).catch((e) => (finder.error = e)); // now with the topics

    // 6. how many marks, how long
    const marks = Number(ask(await p.text({
      message: "How many marks?",
      placeholder: "e.g. 40",
      initialValue: String(Math.min(cfg.marks || 40, MAX_MARKS)),
      validate: (v) => (/^\d+$/.test(v?.trim() || "") && Number(v) > 0 && Number(v) <= MAX_MARKS ? undefined : `A whole number from 1 to ${MAX_MARKS}`),
    })).trim());
    const minutes = Number(ask(await p.text({
      message: `Duration in minutes  ${dim("(2 min per mark; type to change)")}`,
      initialValue: String(marks * 2),
      validate: (v) => (/^\d+$/.test(v?.trim() || "") && Number(v) > 0 ? undefined : "A whole number of minutes"),
    })).trim());
    const outDir = untilde(ask(await p.text({
      message: "Save to folder",
      initialValue: tilde(cfg.outDir),
      validate: (v) => (v?.trim() ? undefined : "Where should the PDF go?"),
    })));

    // 7. finish finding questions (all years, spread out; only as many papers as needed)
    const want = wantFor(marks);
    const bar = p.spinner();
    current = bar;
    bar.start(progressLine("Finding questions", 0));
    finder.onProgress = () => bar.message(progressLine("Finding questions", freshMarks(finder.qs) / want));
    finder.onProgress();
    if (finder.error) throw finder.error;
    await findUntil(want);
    finder.onProgress = null;
    lib.saveTags();
    const qs = finder.qs;
    const found = marksOf(qs);
    const years = new Set(qs.map((q) => sessionYear(q.paper.session)));
    bar.stop(`Found ${qs.length} matching ${acq ? "items" : "questions"} (${found} marks) in ${finder.used.length} papers from ${years.size} year${years.size === 1 ? "" : "s"}`);
    if (finder.failed.length) p.log.warn(`${finder.failed.length} PDF${finder.failed.length > 1 ? "s" : ""} could not be read and were skipped (${finder.failed[0].title}: ${finder.failed[0].error})`);
    if (!qs.length) {
      outro(acq ? "Nothing matched. Try both skills or both levels." : "No questions matched. Try more topics or both levels.");
      return;
    }
    if (found < marks) p.log.warn(`Only ${found} marks of ${acq ? "items" : "questions"} match, so the paper is shorter than ${marks}.`);
    // questions used in the last 14 days only if there are not enough others
    const unused = qs.filter((q) => !recent.has(qid(q)));
    const unusedMarks = marksOf(unused);
    const laneOf = acq ? (q) => q.kind : (q) => q.topics.find((c) => !chosen || chosen.has(c)) || q.topics[0] || "?";
    const picked = unusedMarks >= marks
      ? pickAcrossTypes(unused, marks, laneOf, shareOf)
      : [...unused, ...pickAcrossTypes(qs.filter((q) => recent.has(qid(q))), marks - unusedMarks, laneOf, shareOf)];
    const repeats = picked.filter((q) => recent.has(qid(q))).length;
    if (repeats) p.log.info(`${repeats} ${repeats > 1 ? "questions were" : "question was"} also in a paper from the last 14 days: there were not enough new ones.`);
    const order = new Map((syllabus?.themes || []).flatMap((t) => t.subs).map((s, i) => [s.code, i]));
    // like a mock exam: multiple choice, then each paper type in turn (paper 1B, 2, 3...), each in syllabus order
    picked.sort((a, b) => b.mcq - a.mcq || typeOf(a).localeCompare(typeOf(b), "en", { numeric: true }) || (order.get(laneOf(a)) ?? 999) - (order.get(laneOf(b)) ?? 999) || sessionKey(b.paper.session) - sessionKey(a.paper.session) || String(a.label).localeCompare(String(b.label), "en", { numeric: true }));

    // whole topics read better than long lists: "Number & Algebra, Vectors" / file "Algebra Vectors"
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
    if (acq) for (const k of skills) topicParts.push(k === "reading" ? "Reading" : "Writing"), fileParts.push(k === "reading" ? "Reading" : "Writing");
    const topicNote = topicParts.length > 6 ? `${topicParts.slice(0, 5).join(", ")} +${topicParts.length - 5}` : topicParts.join(", ");
    const levelName = level.length > 1 ? "SL+HL" : level[0];
    const typeNote = paperTypes ? paperTypes.map((t) => `P${t}`).join(" ") : "";
    if (typeNote) fileParts.unshift(typeNote);
    const title = `${subject.name} ${levelName}${typeNote ? ` · ${paperTypes.map((t) => `Paper ${t}`).join(", ")}` : ""}${topicNote ? ` · ${topicNote}` : ""}`;
    const answerKey = cfg.answerKey;
    const space = cfg.writingSpace ? "lines" : "none";

    // 8. build: markschemes are fetched now, only for the papers the picked questions come from
    const total = picked.reduce((n, q) => n + (q.marks || 0), 0);
    const items = await step(progressLine("Building the paper", 0), async (s) => {
      const used = [...new Map(picked.map((q) => [q.paper.slug, q.paper])).values()];
      const docs = [...new Set(picked.flatMap((q) => q.regions.map((r) => r.doc || q.paper.slug)))];
      const steps = (answerKey === "none" ? 0 : used.length) + docs.length + 1;
      let done = 0;
      const tick = () => s.message(progressLine("Building the paper", ++done / steps));
      if (answerKey !== "none") {
        await lib.prepare(used.map((pp) => pp.ms), tick);
        done = used.length; // cached markschemes did not tick
        const fresh = new Map((acq ? lib.languageItems(used) : lib.questions(used, syllabus)).map((q) => [q.id, q]));
        for (const q of picked) Object.assign(q, { answer: fresh.get(q.id)?.answer || [], answerHeader: fresh.get(q.id)?.answerHeader || null });
      }
      // every PDF the paper is cut from, fetched once (two at a time); opened once for the layout checks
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
      if (!acq) {
        for (const pp of used) {
          const first = Math.min(...(lib.extracted(pp.slug)?.questions || []).map((q) => q.regions[0]?.page ?? Infinity));
          if (!(first > 1 && first < Infinity)) continue;
          const pg = pagesOf(files.get(pp.slug));
          const regs = contentRegions(pg, { fromPage: 1 }).filter((r) => r.page < first);
          if (regs.reduce((n, r) => n + pg.textIn(r.page, r.y0, r.y1).length, 0) < 600) continue;
          inserts.set(pp.slug, { name: pp.texts ? "case study" : "source material", regions: regs.map((r) => ({ ...r, file: files.get(pp.slug) })) });
        }
        const booklets = used.filter((pp) => pp.texts && !inserts.has(pp.slug));
        if (booklets.length) {
          s.message(progressLine("Getting case studies and source booklets", done / steps));
          const res = await lib.prepare(booklets.map((pp) => pp.texts));
          if (res.failed.length) p.log.warn(`${res.failed.length} booklet${res.failed.length > 1 ? "s" : ""} could not be read (${res.failed[0].title}: ${res.failed[0].error})`);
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
        const label = acq ? `${shortRef(q.paper, level.length > 1)} · ${q.label}` : `${shortRef(q.paper, level.length > 1)} Q${q.label}${laneOf(q) !== "?" ? ` · ${laneOf(q)}` : ""}`;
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
        };
        list.push(space !== "none" && !acq ? withParts(item, pagesOf(file), cfg.spacePer) : item);
      }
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
        title,
        file: paperFileName(subject.name, levelName, fileParts, total),
        header: [`${total} marks · ${minutes} min · ${list.filter((it) => !it.insert).length} ${acq ? "items" : "questions"} · ${new Date().toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`, chosen && !acq ? `Topics: ${topicParts.join(", ")}` : ""],
        outDir,
        answerKey,
        space,
        sources,
      });
      return { list, outs };
    }, ({ list }) => `Built ${list.filter((i) => !i.insert).length} ${acq ? "items" : "questions"} · ${list.reduce((n, i) => n + (i.marks || 0), 0)} marks${list.some((i) => i.insert) ? ` · with ${list.filter((i) => i.insert).length} case stud${list.filter((i) => i.insert).length > 1 ? "ies/booklets" : "y/booklet"}` : ""}`);
    lib.trimCache();
    rememberUsed(picked.map(qid));
    saveSettings({ subject: subject.slug, marks, outDir });
    p.note(items.outs.map((f) => cyan(f)).join("\n"), "Saved");
    const open = ask(await p.confirm({ message: "Open it now?", initialValue: true }));
    if (open) openFile(items.outs[0]);
    outro("Good luck!");
  } finally {
    await lib.close();
  }
}

async function uninstall() {
  const { plan, run } = await import("./uninstall.js");
  const pl = plan();
  console.log();
  p.intro(`${bold(" piraibqp ")} ${dim(`v${VERSION} · uninstall`)}`);
  const what = [...pl.remove.map((d) => `delete ${tilde(d)}`), ...pl.steps];
  p.note(`${what.length ? what.map((w) => `• ${w}`).join("\n") : "Nothing saved on this computer."}\n\n${dim("Your practice papers are not touched.")}`, "This will");
  const yes = await p.confirm({ message: "Uninstall piraibqp?", initialValue: false });
  if (yes !== true) {
    p.log.info("Nothing was changed.");
    return false;
  }
  for (const line of run(pl)) p.log.info(line);
  outro("piraibqp is uninstalled. Thanks for using it!");
  return true;
}

function help() {
  console.log(`piraibqp ${VERSION}: build IB practice papers from real past-paper questions

  piraibqp              start: build a practice paper, or add writing space to PDFs (? for settings)
  piraibqp refresh      re-read the subject list and guides from the site
  piraibqp cache        show the PDF cache;  piraibqp cache clear  empties it
  piraibqp where        show where piraibqp keeps its index and cache
  piraibqp update       check GitHub for a newer version now
  piraibqp uninstall    remove piraibqp and its saved data (your practice papers are kept)
  piraibqp --version

Site: ${BASE}, mirror ${FALLBACK || "none"}   (PIRAIBQP_SITE / PIRAIBQP_FALLBACK to change)
Data: PIRAIBQP_HOME or the package's data folder`);
}

export async function main(argv) {
  const [cmd, arg] = argv;
  if (cmd === "--version" || cmd === "-v") return console.log(VERSION);
  if (cmd === "--help" || cmd === "-h" || cmd === "help") return help();
  if (cmd === "where") return console.log(dataDir());
  if (cmd === "uninstall") return void (await uninstall());
  if (cmd === "update") {
    p.intro(`${bold(" piraibqp ")} ${dim(`v${VERSION} · update`)}`);
    if (!(await offerUpdate({ force: true }))) outro();
    return;
  }
  if (cmd === "cache") {
    const lib = new Library();
    if (arg === "clear") lib.clearCache();
    const c = lib.cacheInfo();
    return console.log(`${c.files} cached PDFs, ${c.mb.toFixed(1)} MB (cap ${settings().cacheLimitMB} MB) in ${dataDir()}`);
  }
  if (cmd === "refresh") {
    fs.rmSync(path.join(dataDir(), "index", "subjects.json"), { force: true });
    fs.rmSync(path.join(dataDir(), "index", "guides"), { recursive: true, force: true });
    fs.rmSync(path.join(dataDir(), "index", "subjects"), { recursive: true, force: true });
    fs.rmSync(path.join(dataDir(), "index", "syllabus"), { recursive: true, force: true });
    return console.log("Index cleared; it is rebuilt from the site on the next run.");
  }
  if (cmd) {
    help();
    process.exitCode = 1;
    return;
  }
  if (!process.stdin.isTTY) {
    console.error("piraibqp is interactive: run it in a terminal.");
    process.exitCode = 1;
    return;
  }
  try {
    await main_menu();
  } catch (e) {
    p.log.error(e instanceof SiteError || !process.env.DEBUG ? String(e?.message || e) : String(e?.stack || e));
    if (!(e instanceof SiteError)) p.log.message(dim("Run with DEBUG=1 for details, or report it at https://github.com/hxous11/piraibqp/issues"));
    outro("Stopped.");
    process.exitCode = 1;
  }
}

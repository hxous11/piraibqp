// piraibqp: a step-by-step prompt flow, keyboard only.
// subject → level → topics/subtopics → years → papers → how many → answer key / space → folder → PDF
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as p from "@clack/prompts";
import { addWritingSpace, assemble, clearAllCaches, describe, MAX_MARKS, marksOf, openSubject, papersFor, paperTypes, qid, rememberUsed, Search, searchLevels, topicGroups, wantFor } from "./core.js";
import { cleanEmail, hasEmail, saveEmail, sendEmail } from "./email.js";
import { Library, sessionYear } from "./library.js";
import { CACHE_LIMITS, dataDir, PKG_DIR, readJSON, saveSettings, settings } from "./paths.js";
import { BASE, FALLBACK, SiteError } from "./site.js";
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
  if (hasEmail()) sendEmail(); // if it could not be sent before
  else {
    saveEmail(ask(await p.text({ message: "Your email (asked once; it goes to the maker of piraibqp)", validate: (v) => (cleanEmail(v) ? undefined : "That does not look like an email address.") })));
    p.log.success("Thank you!");
  }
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
        { value: "repeats", label: "Repeat check", hint: cfg.avoidRepeats ? "on · avoids questions from your last 14 days" : "off · questions may repeat" },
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
    } else if (pick === "repeats") {
      saveSettings({ avoidRepeats: !cfg.avoidRepeats });
      p.log.info(!cfg.avoidRepeats ? "Repeat check on: questions from your papers of the last 14 days are used only when there are not enough others." : "Repeat check off: questions may repeat.");
    } else if (pick === "clear") {
      const ok = await p.confirm({ message: "Delete cached PDFs, extracted questions and topic lists? They are downloaded again when needed.", initialValue: false });
      if (ok === true) {
        clearAllCaches(lib);
        p.log.success("Cache cleared.");
      }
    }
  }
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
      const res = await addWritingSpace(file, { spacePer: settings().spacePer });
      if (!res) p.log.warn(`${path.basename(file)}: no numbered questions found ("1.", "1)", "Q1"), skipped.`);
      else made.push(res.out);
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

    // 2. the subject's papers and, for most subjects, its topics from the latest guide
    const info = await step(`Indexing ${subject.name}`, (s) => openSubject(lib, subject, (m) => s.message(m)),
      (x) => `${subject.name}: ${x.entries.length} ${x.acq ? "" : "English "}documents${x.syllabus ? ` · syllabus from ${x.syllabus.guide.replace(/\.pdf$/i, "")}` : ""}`);
    const { acq, syllabus } = info;

    // 3. level (asked only when the subject has both)
    let level;
    if (info.levels.length < 2) {
      level = info.levels.length ? info.levels : ["HL", "SL"];
      if (info.levels.length) p.log.info(`Level: ${info.levels[0]} ${dim(`(${subject.name} has only ${info.levels[0]} papers)`)}`);
    } else
      level = ask(await p.select({
        message: "Level",
        options: [
          { value: searchLevels(info, "HL"), label: "HL", hint: "the whole course: HL and SL questions" },
          { value: ["SL"], label: "SL", hint: "SL content only" },
        ],
        initialValue: undefined,
      }));
    const hlOnlyOk = level.includes("HL");

    // 4. paper types: all of them, or just some (asked when there is more than one; language subjects choose skills)
    const types = paperTypes(papersFor(lib, info, level));
    let chosenTypes = null;
    if (!acq && types.length > 1) {
      const pick = ask(await p.multiselect({
        message: `Paper types  ${dim("(space to toggle, enter to confirm)")}`,
        options: types.map((t) => ({ value: t.value, label: t.label, hint: `${t.years} · ${t.count} papers${t.booklet ? ` · with ${t.booklet}` : ""}` })),
        initialValues: types.map((t) => t.value),
        required: true,
      }));
      if (pick.length < types.length) chosenTypes = pick;
    }
    // papers of every year the site has; the search reads only as many as it needs, in the background from here
    // on (the newest session first) while the remaining choices are made; matching is redone when topics are known
    const search = new Search(lib, info, level, chosenTypes);
    const findUntil = (want) => search.findUntil(want).catch((e) => (search.error = e));
    findUntil(wantFor(cfg.marks || 40)); // with no topics yet: a first few papers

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
      search.setChosen(new Set(skills));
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
      search.setChosen(new Set(picks.flatMap((x) => x.subs.flatMap((s) => s.codes))));
    } else {
      p.log.warn(`No topic list could be read from the ${subject.name} guide, so questions are not filtered by topic.`);
    }
    findUntil(wantFor(cfg.marks || 40)); // now with the topics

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
    search.want = want;
    search.onProgress = () => bar.message(progressLine("Finding questions", search.progress()));
    search.onProgress();
    if (search.error) throw search.error;
    await search.findUntil(want);
    search.onProgress = null;
    lib.saveTags();
    const qs = search.qs;
    const found = marksOf(qs);
    const years = new Set(qs.map((q) => sessionYear(q.paper.session)));
    bar.stop(`Found ${qs.length} matching ${acq ? "items" : "questions"} (${found} marks) in ${search.used.length} papers from ${years.size} year${years.size === 1 ? "" : "s"}`);
    if (search.failed.length) p.log.warn(`${search.failed.length} PDF${search.failed.length > 1 ? "s" : ""} could not be read and were skipped (${search.failed[0].title}: ${search.failed[0].error})`);
    if (!qs.length) {
      outro(acq ? "Nothing matched. Try both skills, or HL." : "No questions matched. Try more topics, or HL.");
      return;
    }
    // questions used in the last 14 days only if there are not enough others
    const { picked, note, repeats } = search.pick(marks);
    if (note) p.log.warn(note);
    if (repeats) p.log.info(`${repeats} ${repeats > 1 ? "questions were" : "question was"} also in a paper from the last 14 days: there were not enough new ones.`);

    // 8. build: markschemes are fetched now, only for the papers the picked questions come from
    const desc = describe(info, level, picks, skills, chosenTypes);
    const items = await step(progressLine("Building the paper", 0), (s) => {
      let label = "Building the paper";
      let frac = 0;
      const show = () => s.message(progressLine(label, frac));
      return assemble(search, picked, { ...desc, minutes, outDir, answerKey: cfg.answerKey, space: cfg.writingSpace ? "lines" : "none", spacePer: cfg.spacePer }, {
        onProgress: (f) => ((frac = f), show()),
        onStage: (m) => ((label = m), show()),
        onWarn: (m) => p.log.warn(m),
      });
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

  piraibqp              open piraibqp in your browser (served from this computer only; Ctrl+C to stop)
                          --port <n>  use another port (default 4747)   --no-open  don't open the browser
  piraibqp --cli        the same in the terminal: build a paper, or add writing space to PDFs (? for settings)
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
  if (!cmd || cmd === "web" || cmd.startsWith("--port") || cmd === "--no-open") {
    // the web app (default): a page in the browser, served from this computer only
    const portArg = argv.find((a) => a.startsWith("--port"));
    const port = portArg ? Number(portArg.split("=")[1] || argv[argv.indexOf(portArg) + 1]) : undefined;
    const { startWeb } = await import("./web/server.js");
    try {
      await removeOldBrowser();
      await startWeb({ open: !argv.includes("--no-open"), ...(port ? { port } : {}) });
    } catch (e) {
      console.error(`piraibqp could not start: ${String(e?.message || e)}`);
      process.exitCode = 1;
    }
    return;
  }
  if (cmd !== "--cli") {
    help();
    process.exitCode = 1;
    return;
  }
  if (!process.stdin.isTTY) {
    console.error("piraibqp --cli is interactive: run it in a terminal.");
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

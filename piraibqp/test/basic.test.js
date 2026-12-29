import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { PDFDocument, StandardFonts } from "pdf-lib";

process.env.PIRAIBQP_EMAIL_URL = ""; // tests never write to the real sheet
process.env.PIRAIBQP_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "piraibqp-test-"));
const { metaFromTitle, pairKey } = await import("../src/extract/meta.js");
const { isEnglishSubject } = await import("../src/library.js");
const { findQuestions } = await import("../src/extract/paper.js");
const { findAnswers } = await import("../src/extract/markscheme.js");
const { openPdf, Pages } = await import("../src/pdf.js");
const { buildModel, classify } = await import("../src/classify.js");
const { build } = await import("../src/compose.js");

/** A4 PDF from [[ [x, yFromTop, text], ... ] per page]. */
async function pdf(pages) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const items of pages) {
    const p = doc.addPage([595.28, 841.89]);
    for (const [x, y, t] of items) p.drawText(t, { x, y: 841.89 - y, size: 10, font });
  }
  return doc.save();
}

test("titles: level, paper, zone, language, markscheme", () => {
  assert.deepEqual(
    (({ level, paper, tz, language, kind }) => ({ level, paper, tz, language, kind }))(metaFromTitle("Biology paper 2 TZ1 [German] HL markscheme")),
    { level: "HL", paper: "2", tz: "TZ1", language: "German", kind: "markscheme" },
  );
  const a = metaFromTitle("Biology HL Paper 1A TZA");
  assert.equal(a.level, "HL");
  assert.equal(a.paper, "1A");
  assert.equal(pairKey(metaFromTitle("Physics paper 2 TZ2 SL"), "May 2025"), pairKey(metaFromTitle("Physics paper 2 TZ2 SL markscheme"), "May 2025"));
});

test("only English-language subjects", () => {
  assert.ok(isEnglishSubject("Biology"));
  assert.ok(isEnglishSubject("English A Literature"));
  assert.ok(!isEnglishSubject("French B"));
  assert.ok(!isEnglishSubject("Spanish ab initio"));
});

test("questions are cut at their numbers, furniture excluded", async () => {
  const bytes = await pdf([
    [[300, 40, "- 2 -"], [44, 100, "1."], [70, 100, "Cells divide by mitosis. Outline the stages. [4]"], [44, 300, "2."], [70, 300, "Describe enzyme activity and temperature. [3]"], [500, 800, "Turn over"]],
    [[70, 80, "(Question 2 continued)"], [70, 120, "Explain the role of the active site. [2]"], [44, 400, "3."], [70, 400, "State one function of water. [1]"]],
  ]);
  const qs = findQuestions(new Pages(openPdf(bytes)));
  assert.deepEqual(qs.map((q) => q.label), ["1", "2", "3"]);
  assert.equal(qs[1].regions.length, 2);
  assert.equal(qs[1].marks, 5);
  assert.ok(qs[1].regions[1].y0 > 82, "continuation marker trimmed");
  assert.ok(qs.every((q) => q.regions.every((r) => r.y1 <= 780)));
});

test("multiple-choice key becomes one cell per question", async () => {
  const items = [];
  for (let i = 1; i <= 12; i++) items.push([66 + Math.floor((i - 1) / 6) * 150, 110 + ((i - 1) % 6) * 25, `${i}.`], [90 + Math.floor((i - 1) / 6) * 150, 110 + ((i - 1) % 6) * 25, "ABCD"[i % 4]]);
  const ms = findAnswers(new Pages(openPdf(await pdf([items]))));
  assert.equal(Object.keys(ms.cells).length, 12);
  assert.ok(ms.cells["7"].x1 < 66 + 300);
});

test("classifier picks the subtopic whose guide text matches", () => {
  const model = buildModel([{ key: "A", subs: [
    { code: "A1.1", name: "Water", text: "hydrogen bonds cohesion adhesion solvent polar water molecules" },
    { code: "C1.1", name: "Enzymes and metabolism", text: "enzyme active site substrate denaturation temperature pH" },
  ] }]);
  assert.deepEqual(classify(model, "Explain how temperature affects the active site of an enzyme."), ["C1.1"]);
});

test("composer writes paper + separate key", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "piraibqp-out-"));
  const src = path.join(dir, "src.pdf");
  fs.writeFileSync(src, await pdf([[[44, 100, "1."], [70, 100, "A question. [2]"]]]));
  const outs = await build(
    [{ label: "Test Q1", marks: 2, regions: [{ file: src, page: 0, y0: 90, y1: 120 }], answer: [{ file: src, page: 0, y0: 90, y1: 120 }], answerHeader: null }],
    { title: "T", outDir: dir, answerKey: "separate", space: "lines" },
  );
  assert.equal(outs.length, 2);
  for (const f of outs) assert.ok((await PDFDocument.load(fs.readFileSync(f))).getPageCount() >= 1);
});

test("ids from the site cannot escape the data folder", async () => {
  const { parseRows, SAFE_SLUG } = await import("../src/site.js");
  assert.ok(SAFE_SLUG.test("biology-guide-2025-english-2ac1e458a9b1a34c"));
  assert.ok(!SAFE_SLUG.test("../../etc/passwd"));
  assert.ok(!SAFE_SLUG.test("a/b"));
  const rows = parseRows('<a class="file-row" href="/documents/../x"><span title="Bad">x</span></a>');
  assert.equal(rows.length, 1); // parsed, but listing() drops it: covered by SAFE_SLUG
  const lib = new (await import("../src/library.js")).Library();
  assert.throws(() => lib.pdfPath("../evil"));
});

test("PDF path comes from the page's contentUrl, on this site only", async () => {
  const { pdfPathOf } = await import("../src/site.js");
  assert.equal(pdfPathOf('{"contentUrl":"https://ibdocs.re/p/IB%20PAST/Bio_paper_1A.pdf","x":1}'), "/p/IB%20PAST/Bio_paper_1A.pdf");
  assert.equal(pdfPathOf('{"contentUrl":"https://evil.example/q/x.pdf"}'), null);
  assert.equal(pdfPathOf("<html>no data</html>"), null);
});

test("update: a git checkout fast-forwards to the release tag, and never overwrites local work", async () => {
  const { updateCheckout } = await import("../src/update.js");
  const { execFileSync } = await import("node:child_process");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pq-git-"));
  const g = (cwd, ...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...a], { cwd, stdio: "pipe" });
  const release = (repo, v) => {
    fs.mkdirSync(path.join(repo, "piraibqp"), { recursive: true });
    fs.writeFileSync(path.join(repo, "piraibqp", "package.json"), JSON.stringify({ name: "piraibqp", version: v }));
    g(repo, "add", "-A");
    g(repo, "commit", "-qm", v);
    g(repo, "tag", `v${v}`);
  };
  try {
    const origin = path.join(dir, "origin");
    fs.mkdirSync(origin);
    g(origin, "init", "-q", "-b", "main");
    release(origin, "1.0.0");
    const root = path.join(dir, "clone");
    execFileSync("git", ["clone", "-q", origin, root], { stdio: "pipe" });
    release(origin, "1.1.0");
    assert.throws(() => updateCheckout(root, "1.1.0; rm -rf /", { remote: origin, install: false }), /unexpected version/);
    updateCheckout(root, "1.1.0", { remote: origin, install: false });
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, "piraibqp", "package.json"), "utf8")).version, "1.1.0");
    // a failing install is rolled back: same commit, same node_modules, nothing left over
    release(origin, "1.1.5");
    const pkg = path.join(root, "piraibqp");
    fs.mkdirSync(path.join(pkg, "node_modules"));
    fs.writeFileSync(path.join(pkg, "node_modules", "marker"), "old");
    const head = execFileSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" });
    const broken = [process.execPath, "-e", "require('fs').mkdirSync('node_modules'); require('fs').writeFileSync('node_modules/partial','x'); process.exit(1)"];
    assert.throws(() => updateCheckout(root, "1.1.5", { remote: origin, install: broken }), /nothing was changed/);
    assert.equal(execFileSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" }), head);
    assert.equal(JSON.parse(fs.readFileSync(path.join(pkg, "package.json"), "utf8")).version, "1.1.0");
    assert.ok(fs.existsSync(path.join(pkg, "node_modules", "marker")) && !fs.existsSync(path.join(pkg, "node_modules", "partial")));
    assert.ok(!fs.existsSync(path.join(pkg, "node_modules.old")));
    // a working install replaces node_modules and removes the old copy
    updateCheckout(root, "1.1.5", { remote: origin, install: [process.execPath, "-e", "require('fs').mkdirSync('node_modules'); require('fs').writeFileSync('node_modules/new','x')"] });
    assert.ok(fs.existsSync(path.join(pkg, "node_modules", "new")) && !fs.existsSync(path.join(pkg, "node_modules", "marker")) && !fs.existsSync(path.join(pkg, "node_modules.old")));
    assert.equal(JSON.parse(fs.readFileSync(path.join(pkg, "package.json"), "utf8")).version, "1.1.5");
    // local edits block the update; the tag is not fetched into a dirty tree
    release(origin, "1.2.0");
    fs.writeFileSync(path.join(root, "piraibqp", "package.json"), "{}");
    assert.throws(() => updateCheckout(root, "1.2.0", { remote: origin, install: false }), /local changes/);
    g(root, "checkout", "--", ".");
    // local commits that the tag does not contain are kept: the fast-forward is refused
    fs.writeFileSync(path.join(root, "mine.txt"), "x");
    g(root, "add", "-A");
    g(root, "commit", "-qm", "mine");
    assert.throws(() => updateCheckout(root, "1.2.0", { remote: origin, install: false }));
    assert.ok(fs.existsSync(path.join(root, "mine.txt")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("update: version compare and archive checks", async () => {
  const { newer, installArchive } = await import("../src/update.js");
  const { execFileSync } = await import("node:child_process");
  const crypto = await import("node:crypto");
  assert.ok(newer("0.10.0", "0.9.9") && newer("1.0.0", "0.9.9") && !newer("0.5.0", "0.5.0") && !newer("0.4.9", "0.5.0"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pq-upd-"));
  try {
    const make = (name, files) => {
      const root = path.join(dir, `src-${name}`);
      for (const [f, c] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
        fs.writeFileSync(path.join(root, f), c);
      }
      const tgz = path.join(dir, `${name}.tgz`);
      execFileSync("tar", ["-czf", tgz, "-C", root, ...Object.keys(files).map((f) => f.split("/")[0]).filter((v, i, a) => a.indexOf(v) === i)]);
      const buf = fs.readFileSync(tgz);
      return [buf, crypto.createHash("sha256").update(buf).digest("hex")];
    };
    const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
    const [good, goodSha] = make("good", { "app/package.json": '{"name":"piraibqp","version":"9.9.9"}', "app/bin/piraibqp.js": "" });
    const bundle = path.join(dir, "bundle");
    fs.mkdirSync(bundle);
    installArchive(good, goodSha, "9.9.9", bundle);
    assert.ok(fs.existsSync(path.join(bundle, "app.new", "bin", "piraibqp.js")));
    assert.throws(() => installArchive(good, sha(Buffer.from("x")), "9.9.9", bundle), /checksum/);
    assert.throws(() => installArchive(good, goodSha, "9.9.8", bundle), /expected version/);
    const [evil, evilSha] = make("evil", { "app/package.json": "{}", "other/x.txt": "x" });
    assert.throws(() => installArchive(evil, evilSha, "9.9.9", bundle), /unexpected files/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("topics: short maths subtopics cover every guide section", async () => {
  const { topicGroups, cleanName } = await import("../src/topics.js");
  const sub = (code, hl = false) => ({ code, name: `Long description of ${code}, with detail`, hl });
  const syl = { themes: [{ key: "Topic 1", name: "Number and algebra", subs: [sub("SL 1.2"), sub("SL 1.3"), sub("SL 1.8"), sub("AHL 1.12", true), sub("AHL 1.99", true)] }] };
  const [hl] = topicGroups("Mathematics Analysis and Approaches", syl, true);
  assert.equal(hl.name, "Number & Algebra");
  assert.deepEqual(hl.subs.map((s) => s.name), ["Sequences & Series", "Complex Numbers", "Long description of AHL 1.99, with detail"]);
  assert.deepEqual(hl.subs[0].codes, ["SL 1.2", "SL 1.3", "SL 1.8"]);
  const [sl] = topicGroups("Mathematics Analysis and Approaches", syl, false);
  assert.deepEqual(sl.subs.map((s) => s.name), ["Sequences & Series"]);
  assert.equal(cleanName("Basic concepts (5 hours)"), "Basic concepts");
  const [bio] = topicGroups("Biology", { themes: [{ key: "A", name: "Unity and diversity", subs: [{ code: "A1.1", name: "Water" }] }] });
  assert.equal(bio.name, "A · Unity and diversity");
  assert.equal(bio.subs[0].label, "A1.1  Water");
});

test("writing space: any numbered document is read (lists, '1)', marks or none)", async () => {
  const { PDFDocument, StandardFonts } = await import("pdf-lib");
  const { Pages, openPdf } = await import("../src/pdf.js");
  const { findQuestions } = await import("../src/extract/paper.js");
  const d = await PDFDocument.create();
  const f = await d.embedFont(StandardFonts.Helvetica);
  const pg = d.addPage([612, 792]);
  const t = (s, x, y) => pg.drawText(s, { x, y: 792 - y, size: 11, font: f });
  t("Homework", 72, 60);
  t("1)", 90, 100); t("Define cost.", 108, 100);
  t("2)", 90, 114); t("Bureaucracy[2]", 108, 114);
  t("3)", 90, 128); t("Discuss growth. (6 marks)", 108, 128);
  const qs = findQuestions(new Pages(openPdf(await d.save())), { loose: true });
  assert.deepEqual(qs.map((q) => [q.label, q.marks]), [["1", null], ["2", 2], ["3", 6]]);
  assert.ok(qs.preface?.length, "text before question 1 is kept");
});

test("language acquisition: subjects, booklet roles, sections and writing lines", async () => {
  const { isAcquisition } = await import("../src/library.js");
  assert.ok(isAcquisition("French B") && isAcquisition("Spanish ab initio") && !isAcquisition("Biology"));
  assert.equal(metaFromTitle("French B paper 2 reading comprehension text booklet TZ1 SL French").part, "texts");
  assert.equal(metaFromTitle("Spanish ab initio P2 Listening").part, "listening");
  assert.equal(metaFromTitle("French B paper 1 question booklet HL").part, "reading");
  assert.equal(metaFromTitle("French B paper 1 HL French").part, null);
  const { Library } = await import("../src/library.js");
  const e = (title, session = "May 2025") => ({ slug: title.replace(/\W+/g, "-").toLowerCase(), title, session, meta: metaFromTitle(title) });
  const entries = [
    e("French B paper 1 HL French"), e("French B paper 1 HL markscheme French"),
    e("French B paper 2 reading comprehension question booklet HL French"), e("French B paper 2 reading comprehension text booklet HL French"),
    e("French B paper 2 reading comprehension HL markscheme French"), e("French B listening comprehension HL French"),
  ];
  const papers = new Library().papers(entries, ["HL"], { acq: true });
  assert.deepEqual(papers.map((p) => [p.meta.paper, p.role, !!p.texts, !!p.ms]).sort(), [["1", "writing", false, true], ["2", "reading", true, true]]);

  const { findSections, linesForWords } = await import("../src/extract/language.js");
  const bytes = await pdf([
    [[42, 70, "Texte A"], [42, 100, "Il etait une fois une ville."], [42, 300, "Texte B"], [42, 330, "Un autre texte ici."]],
    [[42, 70, "Texte C"], [42, 100, "Le dernier texte."], [42, 600, "Disclaimer: references"]],
  ]);
  const secs = findSections(new Pages(openPdf(bytes)));
  assert.deepEqual(secs.map((s) => [s.key, s.regions.length, s.regions[0].page]), [["A", 1, 0], ["B", 1, 0], ["C", 1, 1]]);
  assert.ok(secs[0].regions[0].y1 < 300 && secs[2].regions[0].y1 < 600, "sections stop at the next heading / references");
  assert.equal(linesForWords("Écrivez entre 450 et 600 mots.", "HL"), 60);
  assert.equal(linesForWords("Escriba entre 70 y 150 palabras. ... Escriba entre 70 y 150 palabras.", "SL"), 30);
  assert.equal(linesForWords("no limit given", "SL"), 45);
});

test("writing space per part: cut after each [n]", async () => {
  const { partsOf } = await import("../src/space.js");
  const bytes = await pdf([[
    [44, 100, "1."], [70, 100, "A ball is thrown upwards."],
    [70, 130, "(a) State the force on the ball."], [520, 130, "[1]"],
    [70, 170, "(b) (i) Calculate the height."], [520, 170, "[2]"],
    [70, 210, "(ii) Explain the energy change."], [520, 210, "[3]"],
  ]]);
  const pg = new Pages(openPdf(bytes));
  const segs = partsOf(pg, [{ page: 0, y0: 95, y1: 220 }]);
  assert.deepEqual(segs.map((s) => s.marks), [1, 2, 3]);
  assert.ok(segs[0].regions[0].y1 < 165 && segs[1].regions[0].y0 >= segs[0].regions[0].y1);
  assert.equal(partsOf(pg, [{ page: 0, y0: 95, y1: 140 }]).length, 1, "one tag: no split");
});

test("topics: questions are tagged part by part, weighted by marks", async () => {
  const { classifyQuestion } = await import("../src/classify.js");
  const model = buildModel([{ key: "A", subs: [
    { code: "A1.1", name: "Water", text: "hydrogen bonds cohesion adhesion solvent polar water molecules" },
    { code: "C1.1", name: "Enzymes and metabolism", text: "enzyme active site substrate denaturation temperature pH" },
  ] }]);
  const r = classifyQuestion(model, "1. (a) Explain cohesion between water molecules by hydrogen bonds. [4]\n(b) State the effect of temperature on the enzyme active site. [2]", 6);
  assert.equal(r.codes[0], "A1.1");
  assert.ok(r.share["C1.1"] > 0 && r.share["A1.1"] > r.share["C1.1"]);
});

test("settings: only changes are saved; old 0.5 defaults are dropped", async () => {
  const { saveSettings, settings, sub } = await import("../src/paths.js");
  fs.writeFileSync(sub("settings.json"), JSON.stringify({ cacheMB: 200, answerKey: "appended", outDir: "/tmp/x" }));
  assert.equal(settings().cacheLimitMB, 500);
  saveSettings({ spacePer: "question" });
  const saved = JSON.parse(fs.readFileSync(sub("settings.json"), "utf8"));
  assert.equal(saved.cacheMB, undefined);
  assert.equal(saved.spacePer, "question");
  assert.equal(saved.cacheLimitMB, undefined, "defaults are not written");
  fs.writeFileSync(sub("settings.json"), "[1,2]");
  assert.equal(settings().spacePer, "part");
});

test("site: the mirror takes over when the main site cannot be reached", async () => {
  const http = await import("node:http");
  const { execFile } = await import("node:child_process");
  const page = '<a class="file-row" href="/past-papers-by-subject/biology"><span>Biology</span><span class="file-size">9</span></a>';
  const srv = http.createServer((req, res) => res.end(req.url === "/past-papers-by-subject" ? page : "")).listen(0, "127.0.0.1");
  await new Promise((r) => srv.once("listening", r));
  const code = `const { Site } = await import(${JSON.stringify(new URL("../src/site.js", import.meta.url).href)}); const s = new Site(); const l = await s.subjects(); console.log(JSON.stringify([l[0].name, s.base]));`;
  const out = await new Promise((res, rej) => execFile(process.execPath, ["--input-type=module", "-e", code], {
    env: { ...process.env, PIRAIBQP_SITE: "http://127.0.0.1:9", PIRAIBQP_FALLBACK: `http://127.0.0.1:${srv.address().port}` }, timeout: 60000,
  }, (err, stdout, stderr) => (err ? rej(new Error(stderr || err.message)) : res(stdout))));
  const port = srv.address().port;
  srv.close();
  assert.deepEqual(JSON.parse(out), ["Biology", `http://127.0.0.1:${port}`]);
});

test("search: every year is used, spread out, and paying paper kinds come first", async () => {
  const { spreadOrder, PaperQueue } = await import("../src/search.js");
  assert.deepEqual(spreadOrder(5), [0, 4, 2, 1, 3]);
  const sk = (s) => Number(s.slice(-4)) * 2 + (s.startsWith("Nov") ? 1 : 0);
  const papers = [];
  for (let y = 2010; y <= 2025; y++) for (const n of ["1", "2"]) papers.push({ slug: `p${y}-${n}`, session: `May ${y}`, meta: { paper: n, level: "HL" } });
  const q = new PaperQueue(papers, sk);
  const first = q.next(4);
  const years = first.map((p) => Number(p.session.slice(-4)));
  assert.ok(years.includes(2025) && years.includes(2010), "newest and oldest years come first");
  assert.deepEqual(new Set(first.map((p) => p.meta.paper)), new Set(["1", "2"]), "both kinds of paper from the start");
  for (const p of first) q.record(p, p.meta.paper === "2" ? 20 : 0);
  assert.ok(q.next(4).every((p) => p.meta.paper === "2"), "a kind with no matches at all goes to the back");
  assert.equal(q.take((p) => p.slug === "p2015-1").length, 1);
  assert.equal(q.size, papers.length - 9);
});

test("built-in guide: Business management topics without downloading the guide", async () => {
  const { builtInGuide } = await import("../src/guides.js");
  const { buildModel, classifyQuestion } = await import("../src/classify.js");
  const g = builtInGuide("Business Management");
  assert.equal(g.themes.length, 5);
  assert.equal(g.themes.flatMap((t) => t.subs).length, 37);
  assert.ok(g.themes[1].subs.find((s) => s.code === "2.5").hl);
  assert.equal(builtInGuide("Biology"), null);
  const model = buildModel(g.themes);
  assert.equal(classifyQuestion(model, "Calculate the break-even quantity and the margin of safety. [4]", [4]).codes[0], "5.5");
  assert.equal(classifyQuestion(model, "Explain one advantage for WW of being a product-orientated business. [4]", [4]).codes[0], "4.1");
});

test("booklets: a case study or resource booklet is paired with its paper; English A gets marks", async () => {
  const { Library } = await import("../src/library.js");
  const { metaFromTitle } = await import("../src/extract/meta.js");
  const lib = Object.create(Library.prototype);
  const e = (title, session = "May 2019") => ({ slug: title.replace(/\W+/g, "-"), title, session, meta: metaFromTitle(title) });
  const list = [
    e("Business management paper 1 SL"), e("Business management paper 1 HL"), e("Business management paper 2 HL"),
    e("Business management paper 1 case study HLSL"), e("Business management paper 1 pre-released statement HLSL"),
  ];
  const geo = [e("Geography paper 2 question booklet HLSL TZ1"), e("Geography paper 2 resource booklet HLSL TZ1"), e("Geography paper 2 resource booklet HLSL TZ2")];
  assert.equal(metaFromTitle("Business management paper 1 case study HLSL").part, "booklet");
  const ps = [...lib.papers(list, ["HL", "SL"]), ...lib.papers(geo, ["HL", "SL"])]; // one subject's list at a time
  const by = (t) => ps.find((p) => p.title === t);
  assert.equal(ps.length, 4, "booklets are not papers");
  assert.equal(by("Business management paper 1 SL").texts.title, "Business management paper 1 case study HLSL");
  assert.equal(by("Business management paper 1 HL").texts.title, "Business management paper 1 case study HLSL");
  assert.equal(by("Business management paper 2 HL").texts, null);
  assert.equal(by("Geography paper 2 question booklet HLSL TZ1").texts.title, "Geography paper 2 resource booklet HLSL TZ1");
  const lit = lib.papers([e("English A Language and literature paper 1 HL")], ["HL"], { lit: true });
  assert.ok(lit[0].lit);
});

test("web: only this computer, only with the link's key, no cross-site changes", async () => {
  const { startWeb } = await import("../src/web/server.js");
  const web = await startWeb({ port: 0, open: false, log: () => {}, updates: false, signals: false });
  try {
    const base = `http://127.0.0.1:${web.server.address().port}`;
    const key = new URL(web.link).searchParams.get("k");
    assert.equal((await fetch(`${base}/api/ping`).then((r) => r.json())).app, "piraibqp");
    assert.equal((await fetch(`${base}/api/state`)).status, 401, "no key, no access");
    const login = await fetch(`${base}/?k=${key}`, { redirect: "manual" });
    assert.equal(login.status, 302);
    const cookie = login.headers.get("set-cookie").split(";")[0];
    assert.match(login.headers.get("set-cookie"), /HttpOnly; SameSite=Strict/);
    const state = await fetch(`${base}/api/state`, { headers: { cookie } }).then((r) => r.json());
    assert.ok(state.settings.outDir);
    assert.equal((await fetch(`${base}/?k=wrong`, { redirect: "manual" })).status, 401);
    // the email comes first
    const h = { cookie, "x-piraibqp": "1" };
    assert.equal(state.needsEmail, true);
    assert.equal((await fetch(`${base}/api/jobs`, { headers: h })).status, 403);
    assert.equal((await fetch(`${base}/api/email`, { method: "POST", headers: h, body: JSON.stringify({ email: "nobody" }) })).status, 400);
    assert.equal((await fetch(`${base}/api/email`, { method: "POST", headers: h, body: JSON.stringify({ email: "someone@example.com" }) })).status, 200);
    assert.equal((await fetch(`${base}/api/state`, { headers: h }).then((r) => r.json())).needsEmail, false);
    // a change without the app's own header (what a form on another site would send) is refused
    assert.equal((await fetch(`${base}/api/draft`, { method: "PUT", headers: { cookie }, body: "{}" })).status, 403);
    assert.equal((await fetch(`${base}/api/draft`, { method: "PUT", headers: { cookie, "x-piraibqp": "1", origin: "http://evil.example" }, body: "{}" })).status, 403);
    assert.equal((await fetch(`${base}/api/draft`, { method: "PUT", headers: { cookie, "x-piraibqp": "1" }, body: JSON.stringify({ marks: 40 }) })).status, 200);
    assert.equal((await fetch(`${base}/api/state`, { headers: { cookie } }).then((r) => r.json())).draft.marks, 40, "the form is kept");
    // the page's files only, nothing outside its folder
    assert.equal((await fetch(`${base}/app.js`, { headers: { cookie } })).status, 200);
    assert.equal((await fetch(`${base}/..%2f..%2fpackage.json`, { headers: { cookie } })).status, 404);
    // bad builds are refused before anything runs
    const bad = await fetch(`${base}/api/jobs`, { method: "POST", headers: { cookie, "x-piraibqp": "1" }, body: JSON.stringify({ subject: "biology", marks: 999 }) });
    assert.equal(bad.status, 400);
  } finally {
    web.server.close();
  }
});

test("swap: another question for the same place, same paper type and subtopic", async () => {
  const { Search } = await import("../src/core.js");
  const paper = (n) => ({ slug: `p${n}`, session: "May 2024", meta: { paper: "2" } });
  const q = (id, topic, marks, n = 1) => ({ id, topics: [topic], marks, mcq: false, paper: paper(n), share: { [topic]: 1 } });
  const s = Object.create(Search.prototype);
  Object.assign(s, { info: { acq: false }, chosen: new Set(["A1", "B1"]), recent: new Set(["c"]) });
  s.laneOf = (x) => x.topics[0];
  s.qs = [q("a", "A1", 4), q("b", "A1", 5), q("c", "A1", 4), q("d", "B1", 4), q("e", "A1", 9)];
  const picked = [s.qs[0]];
  const alts = s.alternatives(s.qs[0], picked).map((x) => x.id);
  assert.deepEqual(alts, ["b", "e", "c", "d"], "same subtopic first, used in the last 14 days after the others, closest marks");
  assert.deepEqual(s.alternatives(s.qs[0], s.qs), [], "nothing left");
});

test("levels: HL is the whole course (HL and SL papers), SL is SL only", async () => {
  const { searchLevels } = await import("../src/core.js");
  assert.deepEqual(searchLevels({ levels: ["HL", "SL"] }, "HL"), ["HL", "SL"]);
  assert.deepEqual(searchLevels({ levels: ["HL", "SL"] }, "SL"), ["SL"]);
  assert.deepEqual(searchLevels({ levels: ["HL"] }, "SL"), ["HL"], "a subject with only HL papers");
  assert.deepEqual(searchLevels({ levels: [] }, "HL"), ["HL", "SL"]);
});

test("compact: empty bands are not copied, text and diagrams stay whole", async () => {
  const { pieces, isPeriodicTable } = await import("../src/core.js");
  // printed: 100-160 (text, lines 12 pt apart), 300-340 (diagram); nothing between
  const pages = { bands: () => [[100, 112], [116, 128], [132, 160], [300, 340]] };
  const got = pieces(pages, { page: 0, y0: 90, y1: 400, file: "x" });
  assert.deepEqual(got.map((r) => [r.y0, r.y1]), [[97, 163], [297, 343]]);
  assert.equal(got[0].file, "x");
  assert.deepEqual(pieces({ bands: () => [] }, { page: 0, y0: 0, y1: 10 }).length, 1);
  assert.ok(isPeriodicTable("The Periodic Table\n1 H 1.01"));
  assert.ok(!isPeriodicTable("1. Which element is a halogen? A. Na B. Cl C. Ar D. Mg"));
});

test("computer science: the 2027 guide's topics", async () => {
  const { builtInGuide } = await import("../src/guides.js");
  const g = builtInGuide("Computer Science");
  assert.deepEqual(g.themes.map((t) => t.key), ["A1", "A2", "A3", "A4", "B1", "B2", "B3", "B4"]);
  assert.equal(g.themes.flatMap((t) => t.subs).length, 25);
  assert.deepEqual(g.themes.flatMap((t) => t.subs).filter((s) => s.hl).map((s) => s.code), ["A1.4", "A3.4", "A4.2", "A4.3", "B3.2", "B4.1"]);
  assert.ok(g.themes.every((t) => t.subs.every((s) => s.text.length > 100)));
});

test("economics: the guide's topics, HL-only ones, and what questions match", async () => {
  const { builtInGuide } = await import("../src/guides.js");
  const { buildModel, classifyQuestion } = await import("../src/classify.js");
  const g = builtInGuide("Economics");
  const subs = g.themes.flatMap((t) => t.subs);
  assert.deepEqual(g.themes.map((t) => t.subs.length), [2, 12, 7, 10]);
  assert.deepEqual(subs.filter((s) => s.hl).map((s) => s.code), ["2.4", "2.10", "2.11", "2.12"]);
  assert.ok(subs.every((s) => s.text.length > 100 && !/HL only|Diagram:|AO\d/.test(s.text)));
  const model = buildModel(g.themes);
  const main = (q) => classifyQuestion(model, q).codes[0];
  assert.equal(main("Explain how a natural monopoly may arise. [10] Discuss how governments restrict monopoly power. [15]"), "2.11");
  assert.equal(main("Using a Lorenz curve, explain how income inequality might be measured. [10 marks]"), "3.4");
  assert.equal(main("Explain how a tariff affects domestic producers and imports. [10 marks]"), "4.2");
  // "[10 marks]" ends a part just like "[10]"
  const { splitParts } = await import("../src/classify.js");
  assert.deepEqual(splitParts("(a) Explain supply. [10 marks] (b) Evaluate tariffs. [15 marks]").map((x) => x.marks), [10, 15]);
});

test("papers of long questions: the closest total, and a note when it is not what was asked", async () => {
  const { pickAcrossTypes, sizeNote } = await import("../src/core.js");
  const q = (marks, i, paper) => ({ marks, id: `q${i}`, topics: ["2.1"], paper: { slug: `p${i}`, meta: { paper } } });
  const picked = pickAcrossTypes([q(25, 1, "1"), q(25, 2, "1"), q(20, 3, "2"), q(20, 4, "2")], 45, () => "x", () => 1);
  const total = picked.reduce((n, x) => n + x.marks, 0);
  assert.ok(total >= 40 && total <= 50, String(total));
  assert.equal(new Set(picked).size, picked.length);
  assert.equal(sizeNote(60, 300, 62), null);
  assert.match(sizeNote(60, 300, 75), /75 marks, not 60/);
  assert.match(sizeNote(60, 40, 40), /Only 40 marks/);
});

test("economics markscheme: numbers joined to the text above, numbered notes first", async () => {
  const bytes = await pdf([
    [[44, 100, "1. Whenever relevant, carry over marks must be awarded."], [44, 114, "2. Alternative approaches may be taken."], [44, 128, "1."], [70, 142, "Explain price elasticity of demand. [10 marks]"]],
    [[70, 100, "Answers may include a definition of demand."]],
    [[44, 72, "In addition to the assessment criteria"], [44, 84, "2."], [70, 96, "Explain why a country may wish to reduce unemployment. [10 marks]"]],
  ]);
  const ms = findAnswers(new Pages(openPdf(bytes)));
  assert.deepEqual(Object.keys(ms.rows), ["1", "2"]);
  assert.deepEqual(ms.rows["1"].map((r) => r.page), [0, 1, 2].slice(0, ms.rows["1"].length));
  assert.ok(ms.rows["1"][0].y0 > 110, "starts at the question, not at the notes");
  assert.equal(ms.rows["2"][0].page, 2);
});

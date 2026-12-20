// The web app: a small HTTP server that only this computer can reach (127.0.0.1), serving the page in
// ./public and a JSON API over the same build pipeline the terminal flow uses (../core.js).
//
// Safety: requests must carry the session cookie, set by opening the link printed at start (?k=<token>);
// the Host header must be this server (no DNS rebinding); changes need a custom header (no cross-site forms).
// Files are only ever served from the page folder or from papers this server built.
//
// Progress survives a restart: every build is saved as a job file (data/web/jobs/<id>.json). A build that was
// running when the server stopped shows as interrupted and can be resumed; a finished one can still be opened,
// downloaded and have questions swapped (its questions are found again from the papers already on disk).
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { addWritingSpace, assemble, Cancelled, clearAllCaches, describe, MAX_MARKS, openSubject, papersFor, paperTypes, qid, rememberUsed, Search, searchLevels, topicGroups, wantFor } from "../core.js";
import { Library } from "../library.js";
import { outline, pageImage } from "./render.js";
import { CACHE_LIMITS, PKG_DIR, readJSON, saveSettings, settings, sub, writeJSON } from "../paths.js";
import { SiteError } from "../site.js";
import { shortCode } from "../topics.js";
import { applyUpdate, canSelfUpdate, checkForUpdate, manualHint } from "../update.js";

const VERSION = readJSON(path.join(PKG_DIR, "package.json"), {}).version;
const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), "public");
const DEFAULT_PORT = 4747;
const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml" };
const MAX_UPLOAD = 60 * 1024 * 1024;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** The key in the link: kept on disk so a restarted server (and a bookmark) keeps working. */
function token() {
  const file = sub("web", "token");
  let t = "";
  try {
    t = fs.readFileSync(file, "utf8").trim();
  } catch {}
  if (!/^[a-f0-9]{48}$/.test(t)) {
    t = crypto.randomBytes(24).toString("hex");
    fs.writeFileSync(file, t, { mode: 0o600 });
  }
  return t;
}

/** One thing at a time uses the site and the library (it keeps per-subject state). */
function serial() {
  let tail = Promise.resolve();
  return (fn) => {
    const run = tail.then(fn, fn);
    tail = run.catch(() => {});
    return run;
  };
}

const errText = (e) => String(e?.message || e).split("\n")[0];
const jobFile = (id) => sub("web", "jobs", `${id}.json`);
const newId = () => `${Date.now().toString(36)}${crypto.randomBytes(3).toString("hex")}`;
const ID = /^[a-z0-9]{8,24}$/;
/** "May 2025 · Paper 2 TZ1 · Q3" */
const refOf = (q) => `${q.paper.session} · Paper ${q.paper.meta.paper || "?"}${q.paper.meta.tz ? ` ${q.paper.meta.tz}` : ""} · ${/^\d/.test(String(q.label)) ? `Q${q.label}` : q.label}`;

export async function startWeb({ port = Number(process.env.PIRAIBQP_PORT) || DEFAULT_PORT, open = true, log = console.log, updates = true, signals = true } = {}) {
  const key = token();
  const lib = new Library();
  const exclusive = serial();
  const subjectsCache = { list: null };
  const infos = new Map(); // subject slug -> openSubject() result
  const jobs = new Map(); // id -> job (with live search state while the server runs)
  const listeners = new Map(); // id -> Set(res) for progress events
  const spaceOut = new Map(); // id -> file made by "add writing space"
  let update = null;
  let server;

  // ---------- jobs on disk
  const publicJob = (j) => ({
    id: j.id, created: j.created, status: j.status, stage: j.stage, progress: j.progress, title: j.title, subtitle: j.subtitle,
    marks: j.marks, minutes: j.minutes, questions: j.questions || [], warnings: j.warnings || [], error: j.error || null,
    files: (j.outs || []).map((f, i) => ({ index: i, name: path.basename(f), exists: fs.existsSync(f) })), request: j.request,
  });
  const save = (j) => {
    const { search, picked, info, ...rest } = j;
    writeJSON(jobFile(j.id), rest);
  };
  const loadJobs = () => {
    const dir = path.dirname(jobFile("x"));
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".json"))) {
      const j = readJSON(path.join(dir, f), null);
      if (!j?.id || !ID.test(j.id)) continue;
      if (j.status === "running" || j.status === "queued") {
        j.status = "interrupted";
        j.stage = "Stopped when piraibqp was closed";
        save(j);
      }
      jobs.set(j.id, j);
    }
  };
  const emit = (j, final = false) => {
    const set = listeners.get(j.id);
    if (!set) return;
    const data = `data: ${JSON.stringify(publicJob(j))}\n\n`;
    for (const res of set) {
      res.write(data);
      if (final) res.end();
    }
    if (final) listeners.delete(j.id);
  };
  let lastSave = 0;
  const progress = (j, stage, frac) => {
    j.stage = stage;
    j.progress = Math.max(0, Math.min(1, frac));
    emit(j);
    if (Date.now() - lastSave > 2000) save(j), (lastSave = Date.now());
  };

  // ---------- subjects
  async function subjects() {
    if (!subjectsCache.list || Date.now() - subjectsCache.at > 6 * 3600e3) Object.assign(subjectsCache, { list: await lib.subjects(), at: Date.now() });
    return subjectsCache.list;
  }
  async function subjectInfo(slug) {
    const hit = infos.get(slug);
    if (hit && Date.now() - hit.at < 6 * 3600e3) return hit.info; // re-read now and then: the server may run for days
    const s = (await subjects()).find((x) => x.slug === slug);
    if (!s) throw new HttpError(404, "Unknown subject");
    const info = await openSubject(lib, s);
    // the guide could not be fetched (site busy, offline): try it again next time instead of showing no topics for hours
    if (!info.guideFailed) infos.set(slug, { info, at: Date.now() });
    return info;
  }
  /** What the build screen needs: levels, paper types per level, topics with their subtopics. */
  function subjectView(info) {
    const byLevel = {};
    // HL: the whole course (HL and SL papers); SL: SL papers only
    if (!info.levels.length) byLevel["HL+SL"] = paperTypes(papersFor(lib, info, ["HL", "SL"]));
    for (const lv of info.levels) byLevel[lv] = paperTypes(papersFor(lib, info, searchLevels(info, lv)));
    const groups = info.acq ? [] : topicGroups(info.subject.name, info.syllabus, true).map((g) => ({
      key: g.key, name: g.name.includes(" · ") ? g.name.slice(g.name.indexOf(" · ") + 3) : g.name, code: g.name.includes(" · ") ? g.name.split(" · ")[0] : g.key.length <= 3 ? g.key : "",
      subs: g.subs.map((s) => ({ id: s.codes.join("+"), name: s.name, code: s.curated ? "" : shortCode(s.codes[0]), hl: s.hl })),
    }));
    return { slug: info.subject.slug, name: info.subject.name, acq: info.acq, levels: info.levels, types: byLevel, groups };
  }

  // ---------- a build
  function validate(b) {
    if (!b || typeof b !== "object") throw new HttpError(400, "Bad request");
    const marks = Number(b.marks);
    const minutes = Number(b.minutes ?? marks * 2);
    if (!Number.isInteger(marks) || marks < 1 || marks > MAX_MARKS) throw new HttpError(400, `Marks must be 1 to ${MAX_MARKS}`);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1000) throw new HttpError(400, "Minutes must be a whole number");
    const level = Array.isArray(b.level) ? b.level.filter((l) => l === "HL" || l === "SL") : [];
    const str = (a, max = 200) => (Array.isArray(a) ? a.filter((x) => typeof x === "string" && x.length < max).slice(0, 400) : []);
    return {
      subject: String(b.subject || ""), level: level.length ? [...new Set(level)].sort() : ["HL", "SL"], marks, minutes,
      types: b.types ? str(b.types, 8) : null, topics: str(b.topics), skills: str(b.skills, 12).filter((s) => s === "reading" || s === "writing"),
    };
  }

  /** The search, picks and description for a request (inside exclusive()). */
  async function prepare(req) {
    const info = await subjectInfo(req.subject);
    lib.useTags(info.subject, info.syllabus);
    // the request names HL (the whole course) or SL; older requests may name both, which is HL
    const level = searchLevels(info, req.level.includes("HL") ? "HL" : "SL");
    const all = paperTypes(papersFor(lib, info, level)).map((t) => t.value);
    const types = req.types?.length && req.types.length < all.length ? req.types.filter((t) => all.includes(t)) : null;
    const search = new Search(lib, info, level, types?.length ? types : null);
    const groups = info.acq ? [] : topicGroups(info.subject.name, info.syllabus, level.includes("HL"));
    const want = new Set(req.topics);
    const picks = groups.map((g) => ({ group: g, subs: g.subs.filter((s) => want.has(s.codes.join("+"))) })).filter((x) => x.subs.length);
    const skills = info.acq ? (req.skills.length ? req.skills : ["reading"]) : [];
    if (info.acq) search.setChosen(new Set(skills));
    else search.setChosen(new Set(picks.flatMap((x) => x.subs.flatMap((s) => s.codes))));
    const names = new Map(groups.flatMap((g) => g.subs.flatMap((s) => s.codes.map((c) => [c, s.name]))));
    return { info, level, types, search, picks, skills, names, desc: describe(info, level, picks, skills, types) };
  }

  const summarize = (j, ctx, list) => {
    j.questions = list.filter((it) => !it.insert).map((it) => {
      const q = it.question;
      const lane = ctx.search.laneOf(q);
      return { num: it.num, id: qid(q), ref: refOf(q), sub: ctx.info.acq ? (q.kind === "writing" ? "Writing" : "Reading") : ctx.names.get(lane) || (lane === "?" ? "" : lane), marks: q.marks || 0, mcq: !!q.mcq };
    });
    j.pickedIds = list.filter((it) => !it.insert).map((it) => qid(it.question));
    j.marks = list.reduce((n, it) => n + (it.marks || 0), 0);
  };

  async function runJob(j) {
    j.status = "queued";
    j.stage = "Waiting for the build before it";
    j.progress = 0;
    j.error = null;
    j.warnings = [];
    save(j);
    emit(j);
    await exclusive(async () => {
      if (j.cancel) return discard(j); // cancelled while it waited
      j.status = "running";
      const cfg = settings();
      let res = null;
      try {
        progress(j, "Opening the subject", 0.02);
        const ctx = await prepare(j.request);
        const { search, info, desc } = ctx;
        j.search = search;
        if (j.cancel) throw new Cancelled();
        j.title = desc.title;
        j.subtitle = `${j.request.marks} marks · ${j.request.minutes} minutes`;
        search.onProgress = () => progress(j, `Finding questions · ${search.used.length} papers read`, 0.05 + 0.65 * search.progress());
        await search.findUntil(wantFor(j.request.marks));
        search.onProgress = null;
        lib.saveTags();
        if (search.failed.length) j.warnings.push(`${search.failed.length} PDF${search.failed.length > 1 ? "s" : ""} could not be read and were skipped.`);
        if (!search.qs.length) throw new Error(info.acq ? "Nothing matched. Try both skills, or HL." : "No questions matched. Try more topics, more paper types, or HL.");
        const { picked, note, repeats } = search.pick(j.request.marks);
        if (note) j.warnings.push(note);
        if (repeats) j.warnings.push(`${repeats} question${repeats > 1 ? "s were" : " was"} also in a paper from the last 14 days: there were not enough new ones.`);
        let stage = "Building the paper";
        res = await assemble(search, picked, { ...desc, minutes: j.request.minutes, outDir: cfg.outDir, answerKey: cfg.answerKey, space: cfg.writingSpace ? "lines" : "none", spacePer: cfg.spacePer }, {
          onStage: (m) => progress(j, (stage = m), j.progress),
          onProgress: (f) => progress(j, stage, 0.7 + 0.3 * f),
          onWarn: (m) => j.warnings.push(m),
        });
        if (j.cancel) throw new Cancelled();
        lib.trimCache();
        rememberUsed(picked.map(qid));
        saveSettings({ subject: info.subject.slug, marks: j.request.marks });
        Object.assign(j, { search, picked, info: ctx, outs: res.outs, usedSlugs: search.used.map((e) => e.slug), status: "done", stage: "Ready", progress: 1, file: path.basename(res.outs[0]).replace(/\.pdf$/i, "") });
        summarize(j, ctx, res.list);
      } catch (e) {
        if (j.cancel || e instanceof Cancelled) {
          lib.saveTags(); // what was learnt about the papers read is kept; the paper and its questions are not
          return discard(j, res?.outs);
        }
        Object.assign(j, { status: "failed", stage: "Stopped", error: errText(e) });
        if (process.env.DEBUG) log(e?.stack || e);
      }
      save(j);
      emit(j, true);
    });
  }

  /**
   * A cancelled build leaves nothing behind: no job, no PDF, and its questions are not counted as used (so the
   * repeat check is not thrown off by a paper nobody saw). Papers it downloaded stay in the cache for next time.
   */
  function discard(j, outs = j.outs) {
    for (const f of outs || []) fs.rmSync(f, { force: true });
    jobs.delete(j.id);
    fs.rmSync(jobFile(j.id), { force: true });
    Object.assign(j, { status: "cancelled", stage: "Cancelled", search: null });
    emit(j, true);
  }

  /** A finished job's search and questions, found again after a restart (from the papers already on disk). */
  async function revive(j) {
    if (j.search && j.picked) return;
    const ctx = await prepare(j.request);
    const keep = new Set(j.usedSlugs || []);
    ctx.search.used.push(...ctx.search.queue.take((e) => keep.has(e.slug)));
    ctx.search.qs = ctx.search.match(ctx.search.used);
    const byId = new Map(ctx.search.qs.map((q) => [qid(q), q]));
    const picked = (j.pickedIds || []).map((id) => byId.get(id));
    if (!picked.length || picked.some((q) => !q)) throw new HttpError(409, "This paper's questions are no longer on this computer. Build a new one.");
    Object.assign(j, { search: ctx.search, picked, info: ctx });
  }

  async function swap(j, num) {
    return exclusive(async () => {
      await revive(j);
      const ctx = j.info;
      lib.useTags(ctx.info.subject, ctx.info.syllabus);
      const i = num - 1;
      const q = j.picked[i];
      if (!q) throw new HttpError(404, "No such question");
      const alt = ctx.search.alternative(q, j.picked);
      if (!alt) throw new HttpError(409, "There is no other matching question for this place.");
      const picked = [...j.picked];
      picked[i] = alt;
      const cfg = settings();
      for (const f of j.outs || []) fs.rmSync(f, { force: true });
      const res = await assemble(ctx.search, picked, { ...ctx.desc, minutes: j.request.minutes, outDir: cfg.outDir, answerKey: cfg.answerKey, space: cfg.writingSpace ? "lines" : "none", spacePer: cfg.spacePer, file: j.file });
      rememberUsed([qid(alt)]);
      j.picked = res.list.filter((it) => !it.insert).map((it) => it.question);
      j.outs = res.outs;
      summarize(j, ctx, res.list);
      save(j);
      return publicJob(j);
    });
  }

  // ---------- HTTP
  const send = (res, status, body, headers = {}) => {
    const data = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
    res.writeHead(status, { "Content-Type": typeof body === "string" ? "text/plain; charset=utf-8" : "application/json", "Cache-Control": "no-store", ...headers });
    res.end(data);
  };
  const readBody = (req, limit) => new Promise((resolve, reject) => {
    const chunks = [];
    let n = 0;
    req.on("data", (c) => {
      n += c.length;
      if (n > limit) {
        reject(new HttpError(413, "That file is too large"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
  const json = async (req) => {
    try {
      return JSON.parse((await readBody(req, 1024 * 1024)).toString("utf8") || "{}");
    } catch (e) {
      throw e instanceof HttpError ? e : new HttpError(400, "Bad JSON");
    }
  };
  const cookieOf = (req) => Object.fromEntries((req.headers.cookie || "").split(";").map((c) => c.trim().split("=")).filter((x) => x.length === 2))["piraibqp"];
  const safeEqual = (a, b) => typeof a === "string" && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
  const sendFile = (res, file, name, inline) => {
    const stat = fs.statSync(file);
    res.writeHead(200, {
      "Content-Type": "application/pdf",
      "Content-Length": stat.size,
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${name.replace(/[^\x20-\x7e]|"/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      "Cache-Control": "no-store",
      // shown inside piraibqp's own page, never inside another site's
      "Content-Security-Policy": "frame-ancestors 'self'",
      "X-Frame-Options": "SAMEORIGIN",
      "X-Content-Type-Options": "nosniff",
    });
    fs.createReadStream(file).pipe(res);
  };

  function settingsView() {
    const cfg = settings();
    const c = lib.cacheInfo();
    return { outDir: cfg.outDir, writingSpace: cfg.writingSpace, spacePer: cfg.spacePer, answerKey: cfg.answerKey, avoidRepeats: cfg.avoidRepeats, cacheLimitMB: cfg.cacheLimitMB, cacheLimits: CACHE_LIMITS, cacheMB: Math.round(c.mb), cacheFiles: c.files };
  }

  async function api(req, res, url) {
    const m = req.method;
    const parts = url.pathname.split("/").filter(Boolean).slice(1); // after "api"
    const [a, b, c] = parts;
    if (m === "GET" && a === "state") return send(res, 200, { version: VERSION, update, settings: settingsView(), draft: readJSON(sub("web", "draft.json"), null) });
    if (a === "draft" && m === "PUT") {
      const body = await json(req);
      writeJSON(sub("web", "draft.json"), body && typeof body === "object" ? body : null);
      return send(res, 200, { ok: true });
    }
    if (m === "GET" && a === "subjects" && !b) return send(res, 200, (await exclusive(subjects)).map((s) => ({ slug: s.slug, name: s.name, acq: s.acq })));
    if (m === "GET" && a === "subjects" && b) return send(res, 200, subjectView(await exclusive(() => subjectInfo(b))));
    if (a === "jobs" && !b && m === "GET") return send(res, 200, [...jobs.values()].sort((x, y) => y.created - x.created).map(publicJob));
    if (a === "jobs" && !b && m === "POST") {
      const request = validate(await json(req));
      const j = { id: newId(), created: Date.now(), request, status: "queued", title: "", marks: request.marks, minutes: request.minutes };
      jobs.set(j.id, j);
      runJob(j);
      return send(res, 201, publicJob(j));
    }
    if (a === "jobs" && b) {
      const j = ID.test(b) && jobs.get(b);
      if (!j) throw new HttpError(404, "That paper is not here");
      if (!c && m === "GET") return send(res, 200, publicJob(j));
      if (!c && m === "DELETE") {
        if (j.status === "running" || j.status === "queued") throw new HttpError(409, "It is still being built");
        jobs.delete(j.id);
        fs.rmSync(jobFile(j.id), { force: true });
        return send(res, 200, { ok: true });
      }
      if (c === "events" && m === "GET") {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
        res.write(`data: ${JSON.stringify(publicJob(j))}\n\n`);
        if (j.status !== "running" && j.status !== "queued") return res.end();
        if (!listeners.has(j.id)) listeners.set(j.id, new Set());
        listeners.get(j.id).add(res);
        req.on("close", () => listeners.get(j.id)?.delete(res));
        return;
      }
      if (c === "cancel" && m === "POST") {
        if (j.status !== "running" && j.status !== "queued") return send(res, 200, { ok: true, status: j.status });
        j.cancel = true;
        if (j.search) j.search.cancelled = true; // stops after the paper it is reading
        return send(res, 200, { ok: true, status: "cancelling" });
      }
      if (c === "resume" && m === "POST") {
        if (j.status === "running" || j.status === "queued") return send(res, 200, publicJob(j));
        runJob(j);
        return send(res, 200, publicJob(j));
      }
      if (c === "swap" && m === "POST") {
        if (j.status !== "done") throw new HttpError(409, "The paper is not ready yet");
        const { num } = await json(req);
        return send(res, 200, await swap(j, Number(num)));
      }
      // the reader: page sizes, then each page as an image
      if ((c === "pages" || c === "page") && m === "GET") {
        const f = (j.outs || [])[Number(url.searchParams.get("i") || 0)];
        if (!f || !fs.existsSync(f)) throw new HttpError(404, "The PDF is no longer in its folder");
        if (c === "pages") return send(res, 200, outline(f));
        const png = pageImage(f, Number(url.searchParams.get("n")), url.searchParams.get("w"));
        if (!png) throw new HttpError(404, "No such page");
        res.writeHead(200, { "Content-Type": "image/png", "Content-Length": png.length, "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff" });
        return res.end(png);
      }
      if (c === "file" && m === "GET") {
        const f = (j.outs || [])[Number(url.searchParams.get("i") || 0)];
        if (!f || !fs.existsSync(f)) throw new HttpError(404, "The PDF is no longer in its folder");
        return sendFile(res, f, path.basename(f), url.searchParams.get("inline") === "1");
      }
    }
    if (a === "space" && !b && m === "POST") {
      const name = decodeURIComponent(String(req.headers["x-file-name"] || "document.pdf")).replace(/[\\/:*?"<>|\x00-\x1f]+/g, "-").replace(/\.pdf$/i, "").slice(0, 120) || "document";
      const body = await readBody(req, MAX_UPLOAD);
      if (body.subarray(0, 5).toString("latin1") !== "%PDF-") throw new HttpError(400, "That is not a PDF");
      const tmp = sub("web", "uploads", `${newId()}.pdf`);
      fs.writeFileSync(tmp, body);
      try {
        const cfg = settings();
        const r = await exclusive(() => addWritingSpace(tmp, { outDir: path.join(cfg.outDir, "Writing space"), name, spacePer: cfg.spacePer }));
        if (!r) throw new HttpError(422, "No numbered questions found (1., 1), Q1)");
        const id = newId();
        spaceOut.set(id, r.out);
        return send(res, 200, { id, name: path.basename(r.out), questions: r.questions, marked: r.marked });
      } finally {
        fs.rmSync(tmp, { force: true });
      }
    }
    if (a === "space" && b && m === "GET") {
      const f = ID.test(b) && spaceOut.get(b);
      if (!f || !fs.existsSync(f)) throw new HttpError(404, "That file is gone");
      return sendFile(res, f, path.basename(f), false);
    }
    if (a === "settings" && m === "PUT") {
      const body = await json(req);
      const patch = {};
      if (typeof body.outDir === "string" && body.outDir.trim()) patch.outDir = path.resolve(body.outDir.trim().replace(/^~(?=$|[\\/])/, process.env.HOME || process.env.USERPROFILE || "~"));
      if (body.space === "part" || body.space === "question") Object.assign(patch, { writingSpace: true, spacePer: body.space });
      if (body.space === "off") patch.writingSpace = false;
      if (["appended", "separate", "none"].includes(body.answerKey)) patch.answerKey = body.answerKey;
      if (CACHE_LIMITS.includes(body.cacheLimitMB)) patch.cacheLimitMB = body.cacheLimitMB;
      if (typeof body.avoidRepeats === "boolean") patch.avoidRepeats = body.avoidRepeats;
      saveSettings(patch);
      if (patch.cacheLimitMB) lib.trimCache(new Set());
      return send(res, 200, settingsView());
    }
    if (a === "cache" && b === "clear" && m === "POST") {
      await exclusive(() => {
        clearAllCaches(lib);
        infos.clear();
        subjectsCache.list = null;
      });
      return send(res, 200, settingsView());
    }
    if (a === "update" && m === "GET") {
      update = await checkForUpdate(VERSION, { force: true }).catch(() => null);
      return send(res, 200, { version: VERSION, update, canSelfUpdate: canSelfUpdate(), hint: update ? manualHint(update) : null });
    }
    if (a === "update" && m === "POST") {
      const info = update || (await checkForUpdate(VERSION, { force: true }));
      if (!info) return send(res, 200, { message: `piraibqp ${VERSION} is the newest version.` });
      if (!canSelfUpdate()) throw new HttpError(409, manualHint(info));
      let msg;
      try {
        msg = await applyUpdate(info, () => {});
      } catch (e) {
        // the files on disk may be half updated: answer, then stop rather than carry on with them
        if (e.changed) setTimeout(() => stop("Stopped: the update could not be finished or undone."), 300);
        throw new HttpError(500, `Update failed: ${String(e.message || e).split("\n")[0]}`);
      }
      return send(res, 200, { message: `${msg} Stop piraibqp and start it again to use it.`, restart: true });
    }
    if (a === "stop" && m === "POST") {
      send(res, 200, { ok: true });
      setTimeout(() => stop("Stopped from the page."), 100);
      return;
    }
    throw new HttpError(404, "Not found");
  }

  function serveStatic(res, pathname) {
    const rel = pathname === "/" ? "index.html" : pathname.slice(1);
    const file = path.normalize(path.join(PUBLIC, rel));
    if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, "Not found");
    res.writeHead(200, {
      "Content-Type": TYPES[path.extname(file)] || "application/octet-stream",
      "Cache-Control": "no-cache",
      "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    });
    fs.createReadStream(file).pipe(res);
  }

  async function handle(req, res) {
    const addr = server.address();
    const hostOk = [`127.0.0.1:${addr.port}`, `localhost:${addr.port}`].includes(req.headers.host || "");
    if (!hostOk) return send(res, 403, "Forbidden");
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (url.pathname === "/api/ping") return send(res, 200, { app: "piraibqp", version: VERSION });
    // the link printed at start: remember the key in a cookie, then drop it from the address bar
    const k = url.searchParams.get("k");
    if (k && safeEqual(k, key)) {
      res.writeHead(302, { "Set-Cookie": `piraibqp=${key}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000`, Location: "/" });
      return res.end();
    }
    if (!safeEqual(cookieOf(req), key)) {
      res.writeHead(401, { "Content-Type": "text/html; charset=utf-8" });
      return res.end(`<!doctype html><meta charset="utf-8"><title>piraibqp</title><body style="font:16px system-ui;max-width:520px;margin:15vh auto;padding:0 24px;color:#111"><h1 style="font-weight:500">piraibqp</h1><p>Open piraibqp with the link it showed when it started (or start it again: it opens this page for you).</p></body>`);
    }
    if (url.pathname.startsWith("/api/")) {
      if (req.method !== "GET" && req.method !== "HEAD") {
        const origin = req.headers.origin;
        if (req.headers["x-piraibqp"] !== "1" || (origin && origin !== `http://${req.headers.host}`)) return send(res, 403, { error: "Forbidden" });
      }
      try {
        await api(req, res, url);
      } catch (e) {
        const status = e instanceof HttpError ? e.status : e instanceof SiteError ? 502 : 500;
        if (status === 500 && process.env.DEBUG) log(e?.stack || e);
        if (!res.headersSent) send(res, status, { error: errText(e) });
      }
      return;
    }
    if (req.method !== "GET") return send(res, 405, "Method not allowed");
    return serveStatic(res, url.pathname);
  }

  function stop(why) {
    log(why || "Stopping piraibqp.");
    for (const j of jobs.values()) if (j.status === "running" || j.status === "queued") save(j); // shown as interrupted next time
    lib.saveTags();
    server?.close();
    setTimeout(() => process.exit(0), 200).unref();
  }

  // ---------- start
  loadJobs();
  const listen = (p) => new Promise((resolve, reject) => {
    const s = http.createServer((req, res) => handle(req, res).catch(() => !res.headersSent && send(res, 500, "Error")));
    s.once("error", reject);
    s.listen(p, "127.0.0.1", () => resolve(s));
  });
  let chosen = port;
  for (let i = 0; ; i++) {
    try {
      server = await listen(chosen);
      break;
    } catch (e) {
      if (e.code !== "EADDRINUSE" || i >= 10) throw e;
      // already running? then just open it
      const other = await fetch(`http://127.0.0.1:${chosen}/api/ping`).then((r) => r.json()).catch(() => null);
      if (other?.app === "piraibqp") {
        const link = `http://127.0.0.1:${chosen}/?k=${key}`;
        log(`piraibqp is already running: ${link}`);
        if (open) openBrowser(link);
        return null;
      }
      chosen++;
    }
  }
  const link = `http://127.0.0.1:${server.address().port}/?k=${key}`;
  log(`piraibqp ${VERSION} is running at\n\n  ${link}\n\nKeep this window open while you use it. Press Ctrl+C (or Stop in Settings) to stop.`);
  if (open) openBrowser(link);
  if (signals) {
    process.once("SIGINT", () => stop());
    process.once("SIGTERM", () => stop());
  }
  if (updates) checkForUpdate(VERSION).then((u) => {
    update = u;
    if (u) log(`piraibqp ${u.version} is available: Settings → Update in the page.`);
  }).catch(() => {});
  return { server, link, stop };
}

function openBrowser(url) {
  // no shell involved: the URL is passed as a single argument
  const [cmd, args] = process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", url]] : ["xdg-open", [url]];
  try {
    const child = spawn(cmd, args, { detached: true, stdio: "ignore" });
    child.on("error", () => {});
    child.unref();
  } catch {}
}

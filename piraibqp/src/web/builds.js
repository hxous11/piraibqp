// Papers built in the web app. Every build is saved as a job file (data/web/jobs/<id>.json), so a build that was
// running when the server stopped shows as interrupted and can be resumed, and a finished paper can still be
// opened and have questions swapped (its questions are found again from the papers already read).
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { assemble, Cancelled, describe, papersFor, paperTypes, qid, rememberUsed, Search, searchLevels, topicGroups, wantFor } from "../core.js";
import { explain, rename, tryRemove } from "../files.js";
import { readJSON, saveSettings, settings, sub, writeJSON } from "../paths.js";
import { HttpError } from "./http.js";

const jobFile = (id) => sub("web", "jobs", `${id}.json`);
export const newId = () => `${Date.now().toString(36)}${crypto.randomBytes(3).toString("hex")}`;
export const ID = /^[a-z0-9]{8,24}$/;
const MAX_UNDO = 20;
const errText = (e) => String(e?.message || e).split("\n")[0];
/** "May 2025, Paper 2 TZ1, Q3" */
const refOf = (q) => `${q.paper.session}, Paper ${q.paper.meta.paper || "?"}${q.paper.meta.tz ? ` ${q.paper.meta.tz}` : ""}, ${/^\d/.test(String(q.label)) ? `Q${q.label}` : q.label}`;
export const isBusy = (j) => j.status === "running" || j.status === "queued";

/** What the page gets to know about a job. */
export const publicJob = (j) => ({
  id: j.id, created: j.created, status: j.status, step: j.step || 0, detail: j.detail || "", stage: j.stage, progress: j.progress, title: j.title,
  marks: j.marks, minutes: j.minutes, questions: j.questions || [], warnings: j.warnings || [], error: j.error || null,
  files: (j.outs || []).map((f, i) => ({ index: i, name: path.basename(f), exists: fs.existsSync(f) })),
  where: j.where || null, canUndo: !!j.undo?.length, request: j.request,
});

export class Builds {
  constructor({ lib, subjects, exclusive, log }) {
    Object.assign(this, { lib, subjects, exclusive, log });
    this.jobs = new Map();
    this.listeners = new Map(); // id -> Set(res) for progress events
    this.lastSave = 0;
    this.load();
  }

  load() {
    const dir = path.dirname(jobFile("x"));
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".json"))) {
      const j = readJSON(path.join(dir, f), null);
      if (!j?.id || !ID.test(j.id)) continue;
      if (isBusy(j)) {
        Object.assign(j, { status: "interrupted", stage: "Stopped when piraibqp was closed" });
        this.save(j);
      }
      this.jobs.set(j.id, j);
    }
  }

  busy() {
    return [...this.jobs.values()].some(isBusy);
  }

  save(j) {
    const { search, ...rest } = j;
    writeJSON(jobFile(j.id), rest);
  }

  saveRunning() {
    for (const j of this.jobs.values()) if (isBusy(j)) this.save(j); // shown as interrupted next time
  }

  // ---------- progress
  listen(j, res) {
    if (!this.listeners.has(j.id)) this.listeners.set(j.id, new Set());
    this.listeners.get(j.id).add(res);
    return () => this.listeners.get(j.id)?.delete(res);
  }

  emit(j, final = false) {
    const set = this.listeners.get(j.id);
    if (!set) return;
    const data = `data: ${JSON.stringify(publicJob(j))}\n\n`;
    for (const res of set) {
      res.write(data);
      if (final) res.end();
    }
    if (final) this.listeners.delete(j.id);
  }

  progress(j, step, stage, frac, detail = "") {
    Object.assign(j, { step, stage, detail, progress: Math.max(0, Math.min(1, frac)) });
    this.emit(j);
    if (Date.now() - this.lastSave > 2000) this.save(j), (this.lastSave = Date.now());
  }

  // ---------- building
  start(request) {
    const j = { id: newId(), created: Date.now(), request, status: "queued", title: "", marks: request.marks, minutes: request.minutes };
    this.jobs.set(j.id, j);
    this.run(j);
    return j;
  }

  /** The search, topics and description for a request. */
  async prepare(req) {
    const { lib } = this;
    const info = await this.subjects.info(req.subject);
    if (!info) throw new HttpError(404, "Unknown subject");
    // the request names HL (the whole course) or SL; older requests may name both, which is HL
    const level = searchLevels(info, req.level.includes("HL") ? "HL" : "SL");
    const all = paperTypes(papersFor(lib, info, level)).map((t) => t.value);
    const types = req.types?.length && req.types.length < all.length ? req.types.filter((t) => all.includes(t)) : null;
    const search = new Search(lib, info, level, types?.length ? types : null);
    const groups = info.acq ? [] : topicGroups(info.subject.name, info.syllabus, level.includes("HL"));
    const want = new Set(req.topics);
    const picks = groups.map((g) => ({ group: g, subs: g.subs.filter((s) => want.has(s.codes.join("+"))) })).filter((x) => x.subs.length);
    const skills = info.acq ? (req.skills.length ? req.skills : ["reading"]) : [];
    search.setChosen(new Set(info.acq ? skills : picks.flatMap((x) => x.subs.flatMap((s) => s.codes))));
    const names = new Map(groups.flatMap((g) => g.subs.flatMap((s) => s.codes.map((c) => [c, s.name]))));
    return { info, search, names, desc: describe(info, level, picks, skills, types) };
  }

  /** {id, ref, sub, marks, mcq} of a question, for the page. */
  describe(ctx, q) {
    const lane = ctx.search.laneOf(q);
    return { id: qid(q), ref: refOf(q), sub: ctx.info.acq ? (q.kind === "writing" ? "Writing" : "Reading") : ctx.names.get(lane) || (lane === "?" ? "" : lane), marks: q.marks || 0, mcq: !!q.mcq };
  }

  /** Make the PDF from these questions and note them in the job. */
  async make(j, ctx, picked, callbacks, file) {
    const cfg = settings();
    const res = await assemble(ctx.search, picked, { ...ctx.desc, minutes: j.request.minutes, outDir: cfg.outDir, answerKey: cfg.answerKey, space: cfg.writingSpace ? "lines" : "none", spacePer: cfg.spacePer, file }, callbacks);
    const items = res.list.filter((it) => !it.insert);
    return { outs: res.outs, where: res.where, questions: items.map((it) => ({ num: it.num, ...this.describe(ctx, it.question) })), pickedIds: items.map((it) => qid(it.question)), marks: res.total };
  }

  async run(j) {
    Object.assign(j, { status: "queued", step: 0, stage: "Waiting for the build before it", detail: "", progress: 0, error: null, warnings: [], cancel: false });
    this.save(j);
    this.emit(j);
    await this.exclusive(async () => {
      if (j.cancel) return this.discard(j); // cancelled while it waited
      j.status = "running";
      let made = null;
      try {
        this.progress(j, 0, "Opening the subject", 0.02);
        const ctx = await this.prepare(j.request);
        const { search, info } = ctx;
        j.search = search; // for cancel
        if (j.cancel) throw new Cancelled();
        j.title = ctx.desc.title;
        const reading = () => this.progress(j, 1, "Finding questions", 0.05 + 0.65 * search.progress(), `${search.used.length} papers read`);
        search.onProgress = reading;
        reading();
        await search.findUntil(wantFor(j.request.marks));
        search.onProgress = null;
        this.lib.saveTags();
        if (search.failed.length) j.warnings.push(`${search.failed.length} PDF${search.failed.length > 1 ? "s" : ""} could not be read and were skipped.`);
        if (!search.qs.length) throw new Error(info.acq ? "Nothing matched. Try both skills, or HL." : "No questions matched. Try more topics, more paper types, or HL.");
        const { picked, note, repeats } = search.pick(j.request.marks);
        if (note) j.warnings.push(note);
        if (repeats) j.warnings.push(`${repeats} question${repeats > 1 ? "s were" : " was"} also in a paper from the last 14 days: there were not enough new ones.`);
        let step = 2;
        let stage = "Getting the pages";
        made = await this.make(j, ctx, picked, {
          onStage: (m) => ((stage = m), (step = m === "Building the paper" ? 3 : 2), this.progress(j, step, stage, j.progress)),
          onProgress: (f) => this.progress(j, step, stage, 0.7 + 0.3 * f),
          onWarn: (m) => j.warnings.push(m),
        });
        if (j.cancel) throw new Cancelled();
        this.lib.trimCache();
        rememberUsed(made.pickedIds);
        saveSettings({ subject: info.subject.slug, marks: j.request.marks });
        Object.assign(j, made, { undo: [], status: "done", stage: "Ready", detail: "", progress: 1, file: path.basename(made.outs[0]).replace(/\.pdf$/i, "") });
      } catch (e) {
        if (j.cancel || e instanceof Cancelled) {
          this.lib.saveTags(); // what was learnt about the papers read is kept; the paper and its questions are not
          return this.discard(j, made?.outs);
        }
        Object.assign(j, { status: "failed", stage: "Stopped", error: explain(e, "The paper could not be saved.") || errText(e) });
        if (process.env.DEBUG) this.log(e?.stack || e);
      }
      j.search = null;
      this.save(j);
      this.emit(j, true);
    });
  }

  cancel(j) {
    j.cancel = true;
    if (j.search) j.search.cancelled = true; // stops after the paper it is reading
  }

  /**
   * A cancelled build leaves nothing behind: no job, no PDF, and its questions are not counted as used (so the
   * repeat check is not thrown off by a paper nobody saw). Papers it downloaded stay in the cache for next time.
   */
  discard(j, outs = j.outs) {
    this.remove(j, outs);
    Object.assign(j, { status: "cancelled", stage: "Cancelled", search: null });
    this.emit(j, true);
  }

  /** Delete a job and the PDFs it made. sure: stop when a PDF cannot be deleted (it is open in another program). */
  remove(j, outs = j.outs, sure = false) {
    const left = (outs || []).filter((f) => !tryRemove(f));
    if (left.length && sure) throw new HttpError(409, `${path.basename(left[0])} is open in another program. Close it, then delete the paper.`);
    this.jobs.delete(j.id);
    tryRemove(jobFile(j.id));
  }

  // ---------- swapping questions
  /** A finished job's search, and its questions found again in the papers already read. */
  async revive(j) {
    const ctx = await this.prepare(j.request);
    const byId = new Map(ctx.search.all().map((q) => [qid(q), q]));
    ctx.search.qs = ctx.search.only([...byId.values()]);
    const picked = (j.pickedIds || []).map((id) => byId.get(id));
    if (!picked.length || picked.some((q) => !q)) throw new HttpError(409, "This paper's questions are no longer on this computer. Build a new one.");
    return { ctx, picked, byId };
  }

  /** revive(), kept for a moment: the swap choices and their pictures are asked for one after another. */
  async look(j) {
    const key = `${j.id}|${j.pickedIds}`;
    if (this.seen?.key !== key || Date.now() - this.seen.at > 60e3) this.seen = { key, at: Date.now(), got: await this.revive(j) };
    return this.seen.got;
  }

  /** Questions that could take the place of question num, best first. */
  async options(j, num) {
    const { ctx, picked } = await this.look(j);
    if (!picked[num - 1]) throw new HttpError(404, "No such question");
    return ctx.search.alternatives(picked[num - 1], picked).map((q) => this.describe(ctx, q));
  }

  /** The question with this id, among the ones this paper could use. */
  async question(j, id) {
    const { byId } = await this.look(j);
    return byId.get(id) || null;
  }

  async rebuild(j, change) {
    return this.exclusive(async () => {
      const { ctx, picked, byId } = await this.revive(j);
      const next = change(ctx, picked, byId);
      const before = j.pickedIds;
      const old = j.outs || [];
      // the new PDF is made first (under a spare name), so a failure leaves the paper as it was
      const made = await this.make(j, ctx, next, {}, `${j.file} (new)`);
      for (const f of old) tryRemove(f); // one that is open in a PDF reader stays; the new one keeps its spare name
      made.outs = made.outs.map((f, i) => {
        const to = old[i] && path.dirname(old[i]) === path.dirname(f) ? old[i] : f.replace(/ \(new\)(?=[^/\\]*$)/, "");
        if (fs.existsSync(to)) return f; // never write over another file
        try {
          rename(f, to);
          return to;
        } catch {
          return f;
        }
      });
      Object.assign(j, made);
      return before;
    });
  }

  async swap(j, num, id) {
    const before = await this.rebuild(j, (ctx, picked, byId) => {
      const q = picked[num - 1];
      if (!q) throw new HttpError(404, "No such question");
      const alt = id ? byId.get(id) : ctx.search.alternatives(q, picked, 1)[0];
      if (!alt || picked.includes(alt)) throw new HttpError(409, "There is no other matching question for this place.");
      rememberUsed([qid(alt)]);
      return picked.map((x, i) => (i === num - 1 ? alt : x));
    });
    j.undo = [...(j.undo || []), before].slice(-MAX_UNDO);
    this.save(j);
    return publicJob(j);
  }

  async undo(j) {
    const last = j.undo?.at(-1);
    if (!last) throw new HttpError(409, "There is no swap to undo.");
    await this.rebuild(j, (ctx, picked, byId) => {
      const back = last.map((id) => byId.get(id));
      if (back.some((q) => !q)) throw new HttpError(409, "The question that was there is no longer on this computer.");
      return back;
    });
    j.undo = j.undo.slice(0, -1);
    this.save(j);
    return publicJob(j);
  }
}

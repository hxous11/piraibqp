// Subjects for the web app: what the set-up screen shows (levels, paper types, topics) and the question index:
// how many marks of questions each topic has. The index is the questions already read from papers (kept by the
// library, with their topics); reading a subject's other papers goes on in the background, a few at a time,
// and waits while a paper is being built.
import { isRead, marksOf, openSubject, papersFor, paperTypes, Search, searchLevels, topicGroups } from "../core.js";
import { Library, sessionKey } from "../library.js";
import { settings } from "../paths.js";
import { PaperQueue } from "../search.js";
import { SiteError } from "../site.js";
import { shortCode } from "../topics.js";

const KEEP_MS = 6 * 3600e3; // subjects are re-read now and then: the server may run for days
const BATCH = 2;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Subjects {
  /** busy(): a paper is being built now, so background reading waits. */
  constructor(lib = new Library(), busy = () => false) {
    this.lib = lib;
    this.busy = busy;
    this.list = null;
    this.infos = new Map(); // slug -> {info, at}
    this.opening = new Map(); // slug -> promise
    this.reading = new Map(); // slug -> {info, queue, now, skipped, error} (last asked for is read first)
    this.memo = new Map(); // slug|level|types -> {read, qs}
    this.running = false;
    this.stopped = false;
  }

  async all() {
    if (!this.list || Date.now() - this.list.at > KEEP_MS) this.list = { at: Date.now(), subjects: await this.lib.subjects() };
    return this.list.subjects;
  }

  /** openSubject() for a slug, kept; null for a slug that is not a subject. */
  async info(slug) {
    const hit = this.infos.get(slug);
    if (hit && Date.now() - hit.at < KEEP_MS) return hit.info;
    if (!this.opening.has(slug)) {
      this.opening.set(slug, (async () => {
        const s = (await this.all()).find((x) => x.slug === slug);
        if (!s) return null;
        const info = await openSubject(this.lib, s);
        // the guide could not be fetched (site busy, offline): try again next time instead of showing no topics for hours
        if (!info.guideFailed) this.infos.set(slug, { info, at: Date.now() });
        return info;
      })().finally(() => this.opening.delete(slug)));
    }
    return this.opening.get(slug);
  }

  /** What the set-up screen needs: levels, paper types per level, topics with their subtopics. */
  view(info) {
    const { lib } = this;
    const types = {};
    // HL: the whole course (HL and SL papers); SL: SL papers only
    if (!info.levels.length) types["HL+SL"] = paperTypes(papersFor(lib, info, ["HL", "SL"]));
    for (const lv of info.levels) types[lv] = paperTypes(papersFor(lib, info, searchLevels(info, lv)));
    const groups = info.acq ? [] : topicGroups(info.subject.name, info.syllabus, true).map((g) => {
      const [code, name] = g.name.includes(" · ") ? [g.name.split(" · ")[0], g.name.slice(g.name.indexOf(" · ") + 3)] : [g.key.length <= 3 ? g.key : "", g.name];
      return { key: g.key, name, code, subs: g.subs.map((s) => ({ id: s.codes.join("+"), name: s.name, code: s.curated ? "" : shortCode(s.codes[0]), hl: s.hl })) };
    });
    return { slug: info.subject.slug, name: info.subject.name, acq: info.acq, levels: info.levels, types, groups };
  }

  /**
   * Marks of questions there are, from the papers read so far: in all for this choice, and for each topic on its own.
   * done: every paper that can be read was read.
   * choice: {level: ["HL"|"SL"], types, topics: ids, skills}. {marks, topics: {id: marks}, read, total, done, reading, error}
   */
  supply(info, choice) {
    const level = searchLevels(info, choice.level.includes("HL") ? "HL" : "SL");
    const papers = papersFor(this.lib, info, level).filter((e) => !choice.types?.length || choice.types.includes(e.meta.paper || "?"));
    const read = papers.filter((e) => isRead(this.lib, e, info.acq));
    const state = this.reading.get(info.subject.slug);
    const reading = !!state && !state.error && settings().readAhead !== false && (state.queue.size > 0 || state.now);
    const done = !reading && papers.every((e) => state?.skipped.has(e.slug) || isRead(this.lib, e, info.acq));
    const out = { marks: 0, topics: {}, read: read.length, total: papers.length, done, reading, error: state?.error || null };
    if (!read.length) return out;
    const key = [info.subject.slug, level, choice.types].join("|");
    let m = this.memo.get(key);
    if (m?.read !== read.length || m.info !== info) {
      const search = new Search(this.lib, info, level, choice.types);
      m = { read: read.length, info, search, qs: search.all() };
      this.memo.set(key, m);
      while (this.memo.size > 6) this.memo.delete(this.memo.keys().next().value);
    }
    const count = (codes) => marksOf(m.search.only(m.qs, codes));
    if (info.acq) {
      for (const k of ["reading", "writing"]) out.topics[k] = count(new Set([k]));
      out.marks = count(new Set(choice.skills));
      return out;
    }
    const want = new Set(choice.topics);
    const chosen = [];
    for (const s of topicGroups(info.subject.name, info.syllabus, level.includes("HL")).flatMap((g) => g.subs)) {
      const id = s.codes.join("+");
      out.topics[id] = count(new Set(s.codes));
      if (want.has(id)) chosen.push(...s.codes);
    }
    out.marks = count(chosen.length ? new Set(chosen) : null);
    return out;
  }

  /** Read this subject's papers in the background (before any other subject's). */
  readAhead(info) {
    const slug = info.subject.slug;
    if (this.stopped || settings().readAhead === false) return;
    let r = this.reading.get(slug);
    if (!r || r.info !== info || r.error) {
      const queue = new PaperQueue(papersFor(this.lib, info, ["HL", "SL"]), sessionKey);
      queue.take((e) => isRead(this.lib, e, info.acq));
      r = { info, queue, now: false, skipped: new Set(), error: null };
    }
    this.reading.delete(slug);
    this.reading.set(slug, r); // last = next to be read
    if (!this.running) this.loop();
  }

  async loop() {
    this.running = true;
    try {
      for (let batches = 1; !this.stopped && settings().readAhead !== false; batches++) {
        const r = [...this.reading.values()].reverse().find((x) => x.queue.size && !x.error);
        if (!r) break;
        if (this.busy()) {
          await sleep(500);
          continue;
        }
        r.queue.take((e) => isRead(this.lib, e, r.info.acq)); // read by a build meanwhile
        const batch = r.queue.next(BATCH);
        const before = new Set(this.lib.touched);
        r.now = true;
        try {
          const res = await this.lib.prepare(batch.flatMap((e) => [e, r.info.acq ? e.texts : null]));
          r.failing = res.failed.length && !res.fetched ? (r.failing || 0) + 1 : 0;
          if (!r.failing) for (const e of batch) if (!isRead(this.lib, e, r.info.acq)) r.skipped.add(e.slug); // not a readable PDF
          if (r.failing === 2) r.error = "The past-papers website is not answering.";
        } catch (e) {
          r.error = e instanceof SiteError ? e.message : String(e.message || e).split("\n")[0];
        }
        r.now = false;
        // only their questions are needed: these PDFs may leave the cache like any other
        if (!this.busy()) for (const f of this.lib.touched) if (!before.has(f)) this.lib.touched.delete(f);
        if (batches % 10 === 0) this.lib.saveTags();
      }
    } finally {
      this.running = false;
      this.lib.saveTags();
    }
  }

  /** Forget everything (the cache was cleared). */
  reset() {
    this.list = null;
    for (const m of [this.infos, this.reading, this.memo]) m.clear();
  }
}

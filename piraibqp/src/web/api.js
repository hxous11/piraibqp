// The JSON API behind the page: /api/<what>/...
import fs from "node:fs";
import path from "node:path";
import { addWritingSpace, clearAllCaches, MAX_MARKS, pieces } from "../core.js";
import { hasEmail, saveEmail } from "../email.js";
import { tryRemove } from "../files.js";
import { CACHE_LIMITS, readJSON, saveSettings, settings, sub, writeJSON } from "../paths.js";
import { openPdf, Pages } from "../pdf.js";
import { applyUpdate, canSelfUpdate, checkForUpdate, manualHint } from "../update.js";
import { ID, isBusy, newId, publicJob } from "./builds.js";
import { HttpError, readBody, readJson, send, sendPdf, sendPng } from "./http.js";
import { outline, pageImage, questionImage } from "./render.js";

const MAX_UPLOAD = 60 * 1024 * 1024;
const strings = (a, max = 200) => (Array.isArray(a) ? a.filter((x) => typeof x === "string" && x.length < max).slice(0, 400) : []);

/** The part of a request that says which questions: level, paper types, topics, skills. */
function choiceOf(b) {
  if (!b || typeof b !== "object") throw new HttpError(400, "Bad request");
  const level = [...new Set(strings(b.level, 3).filter((l) => l === "HL" || l === "SL"))].sort();
  return { level: level.length ? level : ["HL", "SL"], types: b.types ? strings(b.types, 8) : null, topics: strings(b.topics), skills: strings(b.skills, 12).filter((s) => s === "reading" || s === "writing") };
}

function requestOf(b) {
  const choice = choiceOf(b);
  const marks = Number(b.marks);
  const minutes = Number(b.minutes ?? marks * 2);
  if (!Number.isInteger(marks) || marks < 1 || marks > MAX_MARKS) throw new HttpError(400, `Marks must be 1 to ${MAX_MARKS}`);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1000) throw new HttpError(400, "Minutes must be a whole number");
  return { subject: String(b.subject || ""), ...choice, marks, minutes };
}

/** app: {version, lib, subjects, builds, exclusive, update: {found}, stop()} */
export function createApi(app) {
  const { version, lib, subjects, builds, exclusive } = app;
  const spaceOut = new Map(); // id -> file made by "add writing space"

  const settingsView = () => {
    const c = lib.cacheInfo();
    const { outDir, writingSpace, spacePer, answerKey, avoidRepeats, readAhead, cacheLimitMB } = settings();
    return { outDir, writingSpace, spacePer, answerKey, avoidRepeats, readAhead, cacheLimitMB, cacheLimits: CACHE_LIMITS, cacheMB: Math.round(c.mb), cacheFiles: c.files };
  };

  const infoOf = async (slug) => {
    const info = await subjects.info(slug);
    if (!info) throw new HttpError(404, "Unknown subject");
    return info;
  };

  async function subjectRoutes(req, res, [, slug, what]) {
    if (!slug && req.method === "GET") return send(res, 200, (await subjects.all()).map((s) => ({ slug: s.slug, name: s.name, acq: s.acq })));
    if (slug && !what && req.method === "GET") {
      const info = await infoOf(slug);
      subjects.readAhead(info);
      return send(res, 200, subjects.view(info));
    }
    if (slug && what === "supply" && req.method === "POST") {
      const choice = choiceOf(await readJson(req));
      return send(res, 200, subjects.supply(await infoOf(slug), choice));
    }
    throw new HttpError(404, "Not found");
  }

  async function jobRoutes(req, res, [, id, what], query) {
    const m = req.method;
    if (!id && m === "GET") return send(res, 200, [...builds.jobs.values()].sort((x, y) => y.created - x.created).map(publicJob));
    if (!id && m === "POST") return send(res, 201, publicJob(builds.start(requestOf(await readJson(req)))));
    const j = ID.test(id || "") && builds.jobs.get(id);
    if (!j) throw new HttpError(404, "That paper is not here");
    const fileOf = (i) => {
      const f = (j.outs || [])[Number(i || 0)];
      if (!f || !fs.existsSync(f)) throw new HttpError(404, "The PDF is no longer in its folder");
      return f;
    };
    const ready = () => {
      if (j.status !== "done") throw new HttpError(409, "The paper is not ready yet");
    };
    switch (`${m} ${what || ""}`) {
      case "GET ":
        return send(res, 200, publicJob(j));
      case "DELETE ":
        if (isBusy(j)) throw new HttpError(409, "It is still being built");
        builds.remove(j, j.outs, true);
        return send(res, 200, { ok: true });
      case "GET events":
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
        res.write(`data: ${JSON.stringify(publicJob(j))}\n\n`);
        if (!isBusy(j)) return res.end();
        return req.on("close", builds.listen(j, res));
      case "POST cancel":
        if (!isBusy(j)) return send(res, 200, { ok: true, status: j.status });
        builds.cancel(j);
        return send(res, 200, { ok: true, status: "cancelling" });
      case "POST resume":
        if (!isBusy(j) && j.status !== "done") builds.run(j);
        return send(res, 200, publicJob(j));
      case "GET options":
        ready();
        return send(res, 200, await builds.options(j, Number(query.get("num"))));
      case "GET question": {
        // a question that could be swapped in, as a picture
        ready();
        const q = await builds.question(j, query.get("id"));
        if (!q) throw new HttpError(404, "No such question");
        const regions = [];
        for (const r of q.regions) {
          const file = await lib.pdf(r.doc || q.paper.slug);
          regions.push(...pieces(new Pages(openPdf(fs.readFileSync(file))), { ...r, file }));
        }
        const png = questionImage(query.get("id"), regions, query.get("w"));
        if (!png) throw new HttpError(404, "Nothing to show");
        return sendPng(res, png);
      }
      case "POST swap": {
        ready();
        const { num, id: to } = await readJson(req);
        return send(res, 200, await builds.swap(j, Number(num), typeof to === "string" ? to : null));
      }
      case "POST undo":
        ready();
        return send(res, 200, await builds.undo(j));
      // the reader: page sizes, then each page as an image
      case "GET pages":
        return send(res, 200, outline(fileOf(query.get("i"))));
      case "GET page": {
        const png = pageImage(fileOf(query.get("i")), Number(query.get("n")), query.get("w"));
        if (!png) throw new HttpError(404, "No such page");
        return sendPng(res, png);
      }
      case "GET file": {
        const f = fileOf(query.get("i"));
        return sendPdf(res, f, path.basename(f), query.get("inline") === "1");
      }
    }
    throw new HttpError(404, "Not found");
  }

  async function spaceRoutes(req, res, [, id]) {
    if (!id && req.method === "POST") {
      const name = decodeURIComponent(String(req.headers["x-file-name"] || "document.pdf")).replace(/[\\/:*?"<>|\x00-\x1f]+/g, "-").replace(/\.pdf$/i, "").slice(0, 120) || "document";
      const per = req.headers["x-space-per"] === "question" ? "question" : "part";
      const body = await readBody(req, MAX_UPLOAD);
      if (body.subarray(0, 5).toString("latin1") !== "%PDF-") throw new HttpError(400, "That is not a PDF");
      const tmp = sub("web", "uploads", `${newId()}.pdf`);
      fs.writeFileSync(tmp, body);
      try {
        const r = await exclusive(() => addWritingSpace(tmp, { outDir: path.join(settings().outDir, "Writing space"), name, spacePer: per }));
        if (!r) throw new HttpError(422, "No numbered questions found (1., 1), Q1)");
        const made = newId();
        spaceOut.set(made, r.out);
        return send(res, 200, { id: made, name: path.basename(r.out), questions: r.questions, marked: r.marked });
      } finally {
        tryRemove(tmp);
      }
    }
    if (id && req.method === "GET") {
      const f = ID.test(id) && spaceOut.get(id);
      if (!f || !fs.existsSync(f)) throw new HttpError(404, "That file is gone");
      return sendPdf(res, f, path.basename(f), false);
    }
    throw new HttpError(404, "Not found");
  }

  async function changeSettings(req, res) {
    const body = await readJson(req);
    const patch = {};
    if (typeof body.outDir === "string" && body.outDir.trim()) patch.outDir = path.resolve(body.outDir.trim().replace(/^~(?=$|[\\/])/, process.env.HOME || process.env.USERPROFILE || "~"));
    if (body.space === "part" || body.space === "question") Object.assign(patch, { writingSpace: true, spacePer: body.space });
    if (body.space === "off") patch.writingSpace = false;
    if (["appended", "separate", "none"].includes(body.answerKey)) patch.answerKey = body.answerKey;
    if (CACHE_LIMITS.includes(body.cacheLimitMB)) patch.cacheLimitMB = body.cacheLimitMB;
    for (const k of ["avoidRepeats", "readAhead"]) if (typeof body[k] === "boolean") patch[k] = body[k];
    saveSettings(patch);
    if (patch.cacheLimitMB) lib.trimCache(new Set());
    return send(res, 200, settingsView());
  }

  async function updateRoutes(req, res) {
    if (req.method === "GET") {
      app.update.found = await checkForUpdate(version, { force: true }).catch(() => null);
      return send(res, 200, { version, update: app.update.found, canSelfUpdate: canSelfUpdate(), hint: app.update.found ? manualHint(app.update.found) : null });
    }
    const info = app.update.found || (await checkForUpdate(version, { force: true }));
    if (!info) return send(res, 200, { message: `piraibqp ${version} is the newest version.` });
    if (!canSelfUpdate()) throw new HttpError(409, manualHint(info));
    let msg;
    try {
      msg = await applyUpdate(info, () => {});
    } catch (e) {
      // the files on disk may be half updated: answer, then stop rather than carry on with them
      if (e.changed) setTimeout(() => app.stop("Stopped: the update could not be finished or undone."), 300);
      throw new HttpError(500, `Update failed: ${String(e.message || e).split("\n")[0]}`);
    }
    return send(res, 200, { message: `${msg} Stop piraibqp and start it again to use it.`, restart: true });
  }

  return async function api(req, res, url) {
    const parts = url.pathname.split("/").filter(Boolean).slice(1).map(decodeURIComponent); // after "api"
    const m = req.method;
    // the email is asked for once, before anything else
    if (parts[0] === "email" && m === "POST") {
      if (!saveEmail((await readJson(req)).email)) throw new HttpError(400, "That does not look like an email address.");
      return send(res, 200, { ok: true });
    }
    if (!hasEmail() && !["state", "stop", "update"].includes(parts[0])) throw new HttpError(403, "Enter your email first: reload this page.");
    switch (parts[0]) {
      case "subjects":
        return subjectRoutes(req, res, parts);
      case "jobs":
        return jobRoutes(req, res, parts, url.searchParams);
      case "space":
        return spaceRoutes(req, res, parts);
      case "update":
        if (m === "GET" || m === "POST") return updateRoutes(req, res);
        break;
      case "state":
        if (m === "GET") return send(res, 200, { version, needsEmail: !hasEmail(), update: app.update.found, settings: settingsView(), draft: readJSON(sub("web", "draft.json"), null) });
        break;
      case "draft":
        if (m === "PUT") {
          const body = await readJson(req);
          writeJSON(sub("web", "draft.json"), body && typeof body === "object" ? body : null);
          return send(res, 200, { ok: true });
        }
        break;
      case "settings":
        if (m === "PUT") return changeSettings(req, res);
        break;
      case "cache":
        if (parts[1] === "clear" && m === "POST") {
          await exclusive(() => {
            clearAllCaches(lib);
            subjects.reset();
          });
          return send(res, 200, settingsView());
        }
        break;
      case "stop":
        if (m === "POST") {
          send(res, 200, { ok: true });
          setTimeout(() => app.stop("Stopped from the page."), 100);
          return;
        }
    }
    throw new HttpError(404, "Not found");
  };
}

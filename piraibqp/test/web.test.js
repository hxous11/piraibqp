// The web app from end to end, with a small stand-in for the papers site: set up, count, build, swap, undo, delete.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { PDFDocument, StandardFonts } from "pdf-lib";

process.env.PIRAIBQP_EMAIL_URL = "";
const HOME = (process.env.PIRAIBQP_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "piraibqp-web-")));
const QUESTIONS = ["Explain how a tariff affects domestic producers and imports.", "Explain how a subsidy affects the supply of a good and the market equilibrium."];
const PAPERS = [2021, 2022, 2023, 2024].map((y) => ({ slug: `economics-paper-2-hl-${y}`, title: "Economics paper 2 HL", session: `May ${y}`, y }));

async function paperPdf(y) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const p = doc.addPage([595.28, 841.89]);
  QUESTIONS.forEach((q, i) => {
    p.drawText(`${i + 1}.`, { x: 44, y: 700 - i * 200, size: 11, font });
    p.drawText(`${q} (${y})`, { x: 70, y: 700 - i * 200, size: 9, font });
    p.drawText("[4 marks]", { x: 490, y: 680 - i * 200, size: 9, font });
  });
  return Buffer.from(await doc.save());
}

test("web app: set up, count, build, find questions in the PDF, swap, undo, delete", async () => {
  const pdfs = new Map(await Promise.all(PAPERS.map(async (p) => [p.slug, await paperPdf(p.y)])));
  const site = http.createServer((req, res) => {
    const [, kind, slug] = req.url.match(/^\/(documents|p)\/([\w-]+)/) || [];
    if (!pdfs.has(slug)) return res.writeHead(404).end();
    if (kind === "documents") return res.writeHead(200, { "content-type": "text/html" }).end(`<script>{"contentUrl":"https://site.example/p/${slug}.pdf"}</script>`);
    res.writeHead(200, { "content-type": "application/pdf" }).end(pdfs.get(slug));
  });
  await new Promise((r) => site.listen(0, "127.0.0.1", r));
  process.env.PIRAIBQP_SITE = `http://localhost:${site.address().port}`;
  process.env.PIRAIBQP_FALLBACK = "";
  const { metaFromTitle } = await import("../src/extract/meta.js");
  const raw = PAPERS.map(({ slug, title, session }) => ({ slug, title, session }));
  fs.mkdirSync(path.join(HOME, "index", "subjects"), { recursive: true });
  fs.writeFileSync(path.join(HOME, "index", "subjects.json"), JSON.stringify({ synced: Date.now(), list: [{ slug: "economics", name: "Economics", count: 4 }] }));
  fs.writeFileSync(path.join(HOME, "index", "subjects", "economics.json"), JSON.stringify({ v: 5, synced: Date.now(), raw, entries: raw.map((e) => ({ ...e, meta: metaFromTitle(e.title) })) }));
  const { startWeb } = await import("../src/web/server.js");
  const web = await startWeb({ port: 0, open: false, log: () => {}, updates: false, signals: false });
  const base = `http://127.0.0.1:${web.server.address().port}`;
  const cookie = (await fetch(web.link, { redirect: "manual" })).headers.get("set-cookie").split(";")[0];
  const call = async (p, method = "GET", body) => {
    const r = await fetch(`${base}/api/${p}`, { method, headers: { cookie, "x-piraibqp": "1" }, body: body && JSON.stringify(body) });
    return { status: r.status, type: r.headers.get("content-type"), data: /json/.test(r.headers.get("content-type")) ? await r.json() : Buffer.from(await r.arrayBuffer()) };
  };
  const until = async (fn, what) => {
    for (let i = 0; i < 300; i++) {
      const x = await fn();
      if (x) return x;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.fail(what);
  };
  try {
    await call("email", "POST", { email: "someone@example.com" });
    await call("settings", "PUT", { outDir: path.join(HOME, "out") });
    const view = (await call("subjects/economics")).data;
    assert.equal(view.groups.length, 4);
    assert.equal((await call("subjects/nothing")).status, 404);

    // the background count reads every paper
    const choice = { level: ["HL"], types: null, topics: ["4.2"], skills: [] };
    const supply = await until(async () => {
      const s = (await call("subjects/economics/supply", "POST", choice)).data;
      return s.done && s;
    }, "the count never finished");
    assert.equal(supply.read, 4);
    assert.equal(supply.marks, 16, "one 4-mark tariff question in each of 4 papers");
    assert.equal(supply.topics["4.2"], 16);

    const made = (await call("jobs", "POST", { subject: "economics", marks: 8, minutes: 16, ...choice })).data;
    const job = await until(async () => {
      const j = (await call(`jobs/${made.id}`)).data;
      assert.notEqual(j.status, "failed", j.error);
      return j.status === "done" && j;
    }, "the paper was never built");
    assert.equal(job.questions.length, 2);
    assert.ok(job.where.q[1].y2 > job.where.q[1].y && job.where.q[2], "where each question is in the PDF");
    assert.ok(job.files[0].exists);

    const options = (await call(`jobs/${job.id}/options?num=1`)).data;
    assert.ok(options.length && options.every((o) => !job.questions.some((q) => q.id === o.id)));
    const pic = await call(`jobs/${job.id}/question?id=${encodeURIComponent(options[0].id)}&w=600`);
    assert.equal(pic.type, "image/png");
    const swapped = (await call(`jobs/${job.id}/swap`, "POST", { num: 1, id: options[0].id })).data;
    assert.equal(swapped.questions[0].id, options[0].id);
    assert.equal(swapped.canUndo, true);
    const undone = (await call(`jobs/${job.id}/undo`, "POST")).data;
    assert.equal(undone.questions[0].id, job.questions[0].id);

    // deleting a paper deletes its PDF too
    const file = path.join(HOME, "out", undone.files[0].name);
    assert.ok(fs.existsSync(file));
    assert.equal((await call(`jobs/${job.id}`, "DELETE")).status, 200);
    assert.ok(!fs.existsSync(file));
    assert.equal((await call(`jobs/${job.id}`)).status, 404);
  } finally {
    web.server.close();
    web.server.closeAllConnections();
    site.close();
    site.closeAllConnections();
  }
});

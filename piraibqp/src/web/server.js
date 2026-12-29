// The web app: a small HTTP server that only this computer can reach (127.0.0.1), serving the page in
// ./public and a JSON API over the same build pipeline the terminal flow uses (../core.js).
//
// Safety: requests must carry the session cookie, set by opening the link printed at start (?k=<token>);
// the Host header must be this server (no DNS rebinding); changes need a custom header (no cross-site forms).
// Files are only ever served from the page folder or from papers this server built.
//
// The parts: api.js (what the page can ask), builds.js (papers being made and made), subjects.js (topics, and how
// many marks of questions there are), render.js (pages as pictures).
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { explain } from "../files.js";
import { Library } from "../library.js";
import { PKG_DIR, readJSON, sub } from "../paths.js";
import { SiteError } from "../site.js";
import { sendEmail } from "../email.js";
import { checkForUpdate } from "../update.js";
import { createApi } from "./api.js";
import { Builds } from "./builds.js";
import { HttpError, send } from "./http.js";
import { Subjects } from "./subjects.js";

const VERSION = readJSON(path.join(PKG_DIR, "package.json"), {}).version;
const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), "public");
const DEFAULT_PORT = 4747;
const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml" };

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

/** Builds, swaps and writing space run one at a time. */
function serial() {
  let tail = Promise.resolve();
  return (fn) => {
    const run = tail.then(fn, fn);
    tail = run.catch(() => {});
    return run;
  };
}

const errText = (e) => String(e?.message || e).split("\n")[0];
const cookieOf = (req) => Object.fromEntries((req.headers.cookie || "").split(";").map((c) => c.trim().split("=")).filter((x) => x.length === 2))["piraibqp"];
const safeEqual = (a, b) => typeof a === "string" && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

export async function startWeb({ port = Number(process.env.PIRAIBQP_PORT) || DEFAULT_PORT, open = true, log = console.log, updates = true, signals = true } = {}) {
  const key = token();
  const lib = new Library();
  const exclusive = serial();
  let builds;
  const subjects = new Subjects(lib, () => builds.busy());
  builds = new Builds({ lib, subjects, exclusive, log });
  const update = { found: null };
  const api = createApi({ version: VERSION, lib, subjects, builds, exclusive, update, stop });
  let server;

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
        if (!res.headersSent) send(res, status, { error: explain(e, "The file could not be saved.") || errText(e) });
      }
      return;
    }
    if (req.method !== "GET") return send(res, 405, "Method not allowed");
    return serveStatic(res, url.pathname);
  }

  function stop(why) {
    log(why || "Stopping piraibqp.");
    subjects.stopped = true;
    builds.saveRunning();
    lib.saveTags();
    server?.close();
    setTimeout(() => process.exit(0), 200).unref();
  }

  // ---------- start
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
      // EACCES: Windows keeps some ports for itself (Hyper-V, WSL); then any free one
      if ((e.code !== "EADDRINUSE" && e.code !== "EACCES") || chosen === 0) throw e;
      // already running? then just open it
      const other = e.code === "EADDRINUSE" && await fetch(`http://127.0.0.1:${chosen}/api/ping`).then((r) => r.json()).catch(() => null);
      if (other?.app === "piraibqp") {
        const link = `http://127.0.0.1:${chosen}/?k=${key}`;
        log(`piraibqp is already running: ${link}`);
        if (open) openBrowser(link);
        return null;
      }
      chosen = i >= 10 || e.code === "EACCES" || chosen >= 65535 ? 0 : chosen + 1;
    }
  }
  const link = `http://127.0.0.1:${server.address().port}/?k=${key}`;
  log(`piraibqp ${VERSION} is running at\n\n  ${link}\n\nKeep this window open while you use it. Press Ctrl+C (or Stop in Settings) to stop.`);
  if (open) openBrowser(link);
  if (signals) {
    process.once("SIGINT", () => stop());
    process.once("SIGTERM", () => stop());
    if (process.platform === "win32") process.once("SIGHUP", () => stop()); // its window was closed
  }
  sendEmail(); // if it could not be sent before
  if (updates) checkForUpdate(VERSION).then((u) => {
    update.found = u;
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

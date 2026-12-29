// Reads the document site with plain HTTPS requests that identify themselves as piraibqp.
// Listing pages are read once and cached; a PDF is fetched only when a build needs it. Requests are
// paced (at most two at a time, a pause between starts). No stealth and no challenge solving: a
// verification page stops the run. If the main site cannot be reached, the mirror (same pages, same
// document ids) is used; the main site is tried again after a while.
import fs from "node:fs";
import path from "node:path";
import { request } from "./net.js";
import { PKG_DIR } from "./paths.js";

const clean = (u) => u.replace(/\/+$/, "");
export const BASE = clean(process.env.PIRAIBQP_SITE || "https://dl.ibdocs.re");
export const FALLBACK = clean(process.env.PIRAIBQP_FALLBACK ?? "https://repo.ibdocs.re");
const VERSION = JSON.parse(fs.readFileSync(path.join(PKG_DIR, "package.json"), "utf8")).version;
const UA = `piraibqp/${VERSION} (personal study tool)`;
const PACE_MS = 700; // at least this long between the starts of two requests
const PARALLEL = 2; // requests in flight at once
const BACK_MS = 10 * 60e3; // after this long a site that did not answer is tried again
const MAX_BYTES = 60 * 1024 * 1024; // no single page or PDF is bigger than this
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class SiteError extends Error {}

const SITE_URL = /^(https:\/\/[A-Za-z0-9.-]+|http:\/\/(localhost|127\.0\.0\.1)(:\d{2,5})?)$/;

const ROW = /<a class="file-row" href="([^"]+)">([\s\S]*?)<\/a>/g;
const unescape = (s) =>
  s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").trim();

/** Slugs become file names and URL paths: allow only plain characters (no "/", no ".."). */
export const SAFE_SLUG = /^[A-Za-z0-9][A-Za-z0-9._%-]{0,200}$/;
const safe = (slug) => SAFE_SLUG.test(slug) && !slug.includes("..");

/** Every listing row on a page: {href, title, size}. */
export function parseRows(html) {
  const out = [];
  for (const [, href, inner] of html.matchAll(ROW)) {
    const title = inner.match(/<span title="([^"]*)"/)?.[1] ?? inner.match(/<span>([^<]*)<\/span>/)?.[1] ?? "";
    const size = inner.match(/<span class="file-size">([\s\S]*?)<\/span>/)?.[1] ?? "";
    out.push({ href, title: unescape(title), size: unescape(size.replace(/<[^>]+>/g, "")) });
  }
  return out;
}

/** "May 2025", "November 2024", or the "M26"/"N25" shorthand some folders use. */
export function sessionOf(raw) {
  const s = (raw || "").trim();
  if (/^(May|November) \d{4}$/.test(s)) return s;
  const m = s.match(/\b([MN])(\d{2})\b/);
  return m ? `${m[1] === "M" ? "May" : "November"} 20${m[2]}` : null;
}

export class Site {
  // only a bare https origin (a local http one for testing) is used as a site: no paths, no credentials
  #all = [BASE, FALLBACK].filter((b, i, a) => b && SITE_URL.test(b) && a.indexOf(b) === i);
  #bases = [...this.#all];
  #leftAt = 0; // when the main site was given up
  #active = 0;
  #queue = [];
  #nextStart = 0;

  /** The site in use now (the mirror after the main site failed). */
  get base() {
    return this.#bases[0];
  }

  async close() {}

  /** Wait for a free slot and the pacing gap; release() when done. */
  async #slot() {
    if (this.#active >= PARALLEL) await new Promise((r) => this.#queue.push(r));
    this.#active++;
    const wait = this.#nextStart - Date.now();
    this.#nextStart = Math.max(Date.now(), this.#nextStart) + PACE_MS;
    if (wait > 0) await sleep(wait);
    return () => {
      this.#active--;
      this.#queue.shift()?.();
    };
  }

  /**
   * GET one URL: bytes. Up to three tries per site; when the main site cannot be reached (network error,
   * timeout, 5xx) the mirror takes over for a while. A verification page stops everything.
   */
  async get(urlPath, { pdf = false } = {}) {
    if (!this.#bases.length) throw new SiteError(`PIRAIBQP_SITE must be a plain https address like https://dl.ibdocs.re (got ${BASE}).`);
    if (!urlPath.startsWith("/") || urlPath.startsWith("//")) throw new SiteError(`Unexpected path: ${urlPath}`);
    if (this.#bases.length < this.#all.length && Date.now() - this.#leftAt > BACK_MS) this.#bases = [...this.#all];
    let last;
    for (;;) {
      const base = this.#bases[0];
      for (let attempt = 0; attempt < 3; attempt++) {
        const release = await this.#slot();
        try {
          return await this.#fetch(base, urlPath, pdf);
        } catch (e) {
          if (e instanceof SiteError) throw e;
          last = e;
        } finally {
          release();
        }
        if (this.#bases.length > 1 && this.#bases[0] === base) break; // the mirror is tried at once
        await sleep(1500 * (attempt + 1));
      }
      if (this.#bases.length > 1 && this.#bases[0] === base) {
        this.#bases.shift(); // the main site is down: the mirror for now
        this.#leftAt = Date.now();
        continue;
      }
      break;
    }
    this.#bases = [...this.#all]; // the next request tries both again
    throw new Error(siteDown(last));
  }

  async #fetch(base, urlPath, pdf) {
    const r = await request(base + urlPath, {
      headers: { "User-Agent": UA, Accept: pdf ? "application/pdf" : "text/html" },
      redirect: "follow",
      signal: AbortSignal.timeout(90000),
    });
    if (!r.url.startsWith(`${base}/`)) throw new SiteError(`${base} sent piraibqp to another site (${new URL(r.url).host}); stopping.`);
    const challenge = () => new SiteError(`${base} is showing a verification page; piraibqp does not solve those. Try again later.`);
    if ((r.status === 403 || r.status === 503) && /just a moment|challenge|captcha/i.test(await r.clone().text().catch(() => ""))) throw challenge();
    if (r.status === 404) throw new SiteError(`Not found on the site: ${urlPath}`);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    if (Number(r.headers.get("content-length") || 0) > MAX_BYTES) throw new Error("response too large");
    const body = await readCapped(r);
    if (!pdf && /<title>\s*Just a moment/i.test(body.subarray(0, 4000).toString())) throw challenge();
    return body;
  }

  async html(urlPath) {
    return (await this.get(urlPath)).toString("utf8");
  }

  /** Past-paper subjects: [{slug, name, count}] */
  async subjects() {
    const rows = parseRows(await this.html("/past-papers-by-subject"))
      .filter((r) => r.href.startsWith("/past-papers-by-subject/"))
      .map((r) => ({ slug: r.href.split("/").pop(), name: r.title, count: Number(r.size) || 0 }))
      .filter((r) => safe(r.slug));
    if (!rows.length) throw new SiteError("Could not read the subject list (the site layout may have changed).");
    return rows;
  }

  /** Every document of one subject: [{slug, title, session}] */
  async listing(subjectSlug) {
    if (!safe(subjectSlug)) throw new SiteError(`Unexpected subject id: ${subjectSlug}`);
    return parseRows(await this.html(`/past-papers-by-subject/${subjectSlug}`))
      .filter((r) => r.href.startsWith("/documents/"))
      .map((r) => ({ slug: r.href.slice("/documents/".length), title: r.title, session: sessionOf(r.size) }))
      .filter((r) => safe(r.slug));
  }

  /**
   * Guides for one subject: read the group pages under /subject-guides, then only the folder named
   * like the subject. [{trail, slug, title}]
   */
  async guidesFor(subjectName) {
    const norm = (x) => x.toLowerCase().replace(/[^a-z]+/g, " ").trim();
    const want = norm(subjectName);
    const out = [];
    const docs = (rows, trail) => {
      for (const r of rows)
        if (r.href.startsWith("/documents/") && safe(r.href.slice(11))) out.push({ trail, slug: r.href.slice(11), title: r.title });
    };
    const groups = parseRows(await this.html("/subject-guides")).filter((r) => r.href.startsWith("/subject-guides/") && !/donated|exam pack/i.test(r.title));
    for (const g of groups) {
      const rows = await this.html(g.href);
      const parsed = parseRows(rows);
      docs(parsed.filter((r) => norm(r.title).startsWith(`${want} guide`)), [g.title]);
      const folder = parsed.find((r) => r.href.startsWith("/subject-guides/") && norm(r.title) === want);
      if (folder) {
        docs(parseRows(await this.html(folder.href)), [g.title, folder.title]);
        break;
      }
    }
    return out;
  }

  /** /documents/<slug> names its PDF (schema.org contentUrl); fetch that file from this site. */
  async download(slug) {
    if (!safe(slug)) throw new SiteError(`Unexpected document id: ${slug}`);
    const named = pdfPathOf(await this.html(`/documents/${slug}`));
    if (!named) throw new Error(`No PDF is linked from ${slug}`);
    const body = await this.get(named, { pdf: true });
    if (body.subarray(0, 4).toString() !== "%PDF") throw new Error(`${slug}: the file is not a PDF`);
    return body;
  }
}

/** Why nothing could be loaded: the website's own problem, or this computer's connection. */
export function siteDown(e) {
  const code = String(e?.cause?.code || e?.message || e).split("\n")[0];
  if (/^HTTP 5/.test(code)) return `The past-papers website is down right now (${code}). Nothing is wrong with your computer or piraibqp: try again later.`;
  return `The past-papers website could not be reached (${code}). Check your internet connection, then try again.`;
}

/** The body, stopping as soon as it passes MAX_BYTES (a missing or wrong content-length cannot fill memory). */
async function readCapped(r) {
  const chunks = [];
  let n = 0;
  for await (const c of r.body) {
    n += c.length;
    if (n > MAX_BYTES) throw new Error("response too large"); // leaving the loop cancels the download
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

/** "/p/....pdf" from the page's JSON-LD contentUrl (any host: the file lives on this site too). */
export function pdfPathOf(html) {
  const m = html.match(/"contentUrl"\s*:\s*"(https?:\/\/[^"]+?\.pdf)"/i) || html.match(/contentUrl\\?"\s*:\s*\\?"(https?:\/\/[^"\\]+?\.pdf)/i);
  if (!m) return null;
  try {
    const u = new URL(m[1]);
    return u.pathname.startsWith("/p/") && !u.pathname.includes("..") ? u.pathname : null;
  } catch {
    return null;
  }
}

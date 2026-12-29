// Update check: on every start, ask GitHub for the latest release of piraibqp. If it is newer, the app offers
// to update itself:
//   - standalone installer  -> downloads the release's app archive, checks its SHA-256 against the
//                              release's SHA256SUMS.txt, unpacks it next to app/ as app.new/; the launcher
//                              swaps it in on the next start (the runtime/ folder is kept)
//   - git checkout (cloned from GitHub and installed from there, e.g. `npm install -g ./piraibqp`)
//                          -> fetches the release's tag from github.com and fast-forwards to it, then reinstalls
//                              the dependencies (refuses when the checkout has local changes)
//   - otherwise -> shows how to update. npm copies (piraibqp is no longer updated on npm) are told to switch
//     to the installers from the GitHub releases.
// Only github.com / its release download hosts are contacted; nothing runs from the download until the
// checksum matches and the archive's file list has been checked.
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { tryRemove } from "./files.js";
import { request } from "./net.js";
import { BUNDLE_DIR, PKG_DIR, readJSON, sub, writeJSON } from "./paths.js";

export const REPO = "hxous11/piraibqp";
const API = `https://api.github.com/repos/${REPO}/releases/latest`;
const DAY = 864e5;
const ALLOWED_HOSTS = new Set(["api.github.com", "github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"]);

/** "0.10.1" > "0.9.3". Pre-release tags are ignored. */
export function newer(a, b) {
  const pa = String(a).replace(/^v/, "").split(/[.-]/).map(Number);
  const pb = String(b).replace(/^v/, "").split(/[.-]/).map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  }
  return false;
}

// Windows has its own tar; the one from Git for Windows, often found first, reads "C:\\..." as another computer
const TAR = process.platform === "win32" ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe") : "tar";

async function get(url, { json = false, max = 80 * 1024 * 1024, timeout = 4000, etag = null, meta = {} } = {}) {
  const u = new URL(url);
  if (u.protocol !== "https:" || !ALLOWED_HOSTS.has(u.host)) throw new Error(`refusing to download from ${u.host}`);
  const headers = { "User-Agent": "piraibqp-updater", Accept: json ? "application/vnd.github+json" : "application/octet-stream" };
  if (etag) headers["If-None-Match"] = etag;
  const r = await request(url, { headers, redirect: "follow", signal: AbortSignal.timeout(timeout) });
  if (!ALLOWED_HOSTS.has(new URL(r.url).host)) throw new Error(`download redirected to ${new URL(r.url).host}`);
  meta.etag = r.headers.get("etag");
  if (r.status === 304) return null; // unchanged since the last check
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > max) throw new Error("download too large");
  return json ? JSON.parse(buf.toString("utf8")) : buf;
}

/**
 * The latest release if it is newer than `current`: {version, notes, assets, url} | null.
 * GitHub is asked on every start (a quick conditional request: "anything new since this ETag?"), so a release
 * is offered as soon as it is out. If you said "not now" to a version, it is not offered again for a day
 * (force: always).
 */
export async function checkForUpdate(current, { force = false } = {}) {
  if (process.env.PIRAIBQP_NO_UPDATE_CHECK) return null;
  const file = sub("index", "update.json");
  let info = readJSON(file, null);
  try {
    const meta = {};
    const rel = await get(API, { json: true, max: 2 * 1024 * 1024, timeout: 3000, etag: info?.etag, meta });
    if (rel && !rel.draft && !rel.prerelease) {
      info = {
        checked: Date.now(),
        etag: meta.etag || null,
        version: String(rel.tag_name || "").replace(/^v/, ""),
        notes: String(rel.body || "").split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 6).join("\n"),
        url: String(rel.html_url || `https://github.com/${REPO}/releases/latest`),
        assets: (rel.assets || []).map((a) => ({ name: String(a.name), url: String(a.browser_download_url), size: a.size })),
        declined: info?.declined || null,
      };
      writeJSON(file, info);
    }
  } catch {
    // offline or GitHub busy: use what the last check found
  }
  if (!info?.version || !/^\d+\.\d+\.\d+$/.test(info.version) || !newer(info.version, current)) return null;
  if (!force && info.declined?.version === info.version && Date.now() - info.declined.at < DAY) return null;
  return info;
}

/** The user said "not now" to this version: ask again tomorrow. */
export function snooze(version) {
  const file = sub("index", "update.json");
  const info = readJSON(file, null);
  if (info) writeJSON(file, { ...info, declined: { version, at: Date.now() } });
}

/** The git checkout this copy runs from (piraibqp/ inside a clone of the repository), or null. */
export function checkoutRoot() {
  const root = path.dirname(PKG_DIR);
  return path.basename(PKG_DIR) === "piraibqp" && fs.existsSync(path.join(root, ".git")) ? root : null;
}

/** How this copy was installed: "bundle" | "git" | "npm-global" | "npm-local" | "npx" | "other" */
export function installKind() {
  if (BUNDLE_DIR) return "bundle";
  if (checkoutRoot()) return "git";
  if (/[\\/]_npx[\\/]/.test(PKG_DIR)) return "npx";
  if (/[\\/](lib[\\/]node_modules|npm[\\/]node_modules)[\\/]piraibqp$/.test(PKG_DIR)) return "npm-global";
  if (/[\\/]node_modules[\\/]piraibqp$/.test(PKG_DIR)) return "npm-local";
  return "other";
}

function writable(dir) {
  try {
    fs.accessSync(dir, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** Can this copy update itself in place? */
export function canSelfUpdate() {
  const kind = installKind();
  if (kind === "bundle") return writable(BUNDLE_DIR);
  if (kind === "git") return !process.env.PIRAIBQP_NO_GIT_UPDATE && checkoutClean(checkoutRoot());
  return false;
}

const git = (root, args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 180000 });

/** git is installed, and the checkout has no local changes that an update could clash with. */
function checkoutClean(root) {
  try {
    return git(root, ["status", "--porcelain", "--untracked-files=no"]).trim() === "";
  } catch {
    return false;
  }
}

/** What the user should do by hand when the app cannot update itself. */
export function manualHint(info) {
  const kind = installKind();
  if (kind === "git") return process.env.PIRAIBQP_NO_GIT_UPDATE ? "PIRAIBQP_NO_GIT_UPDATE is set: this checkout is not updated by piraibqp." : `This copy runs from a git checkout (${checkoutRoot()}). Commit or stash your changes, then update it with:  git pull`;
  const get = `Download the installer for your system from https://github.com/${REPO}/releases`;
  if (kind === "npm-global" || kind === "npm-local" || kind === "npx")
    return `piraibqp is no longer updated on npm. ${get}; installed copies update themselves.${kind === "npx" ? "" : `\nThen remove the npm copy:  ${kind === "npm-global" && process.platform !== "win32" ? "sudo " : ""}npm uninstall${kind === "npm-global" ? " -g" : ""} piraibqp`}`;
  return `${get}.`;
}

/** Standalone install: fetch piraibqp-<v>-app.tar.gz, verify, unpack to <bundle>/app.new. */
async function updateBundle(info, onProgress = () => {}) {
  const name = `piraibqp-${info.version}-app.tar.gz`;
  const asset = info.assets.find((a) => a.name === name);
  const sums = info.assets.find((a) => a.name === "SHA256SUMS.txt");
  if (!asset || !sums) throw new Error(`the release has no ${name} / SHA256SUMS.txt`);
  onProgress(0.1);
  const expected = (await get(sums.url, { max: 1024 * 1024, timeout: 20000 })).toString("utf8").split("\n")
    .map((l) => l.trim().split(/\s+/)).find((x) => x[1] === name)?.[0];
  if (!/^[0-9a-f]{64}$/.test(expected || "")) throw new Error("no checksum for the update");
  onProgress(0.2);
  const tgz = await get(asset.url, { timeout: 180000 });
  onProgress(0.8);
  installArchive(tgz, expected, info.version, BUNDLE_DIR);
  onProgress(1);
}

/** Check an app archive (checksum, file list, version) and unpack it to <bundleDir>/app.new. */
export function installArchive(tgz, expected, version, bundleDir) {
  if (crypto.createHash("sha256").update(tgz).digest("hex") !== expected) throw new Error("the download does not match its checksum");
  const name = "app.tar.gz";
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "piraibqp-update-"));
  try {
    const file = path.join(tmp, name);
    fs.writeFileSync(file, tgz);
    // every entry must sit inside app/ : no absolute paths, no "..", no links
    const list = execFileSync(TAR, ["-tvzf", file], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).split("\n").filter(Boolean);
    const names = execFileSync(TAR, ["-tzf", file], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).split("\n").filter(Boolean);
    if (!names.length || names.some((n) => !/^(\.\/)?app(\/|$)/.test(n) || n.split(/[\\/]/).includes("..") || path.isAbsolute(n)))
      throw new Error("unexpected files in the update");
    if (list.some((l) => /^[lh]/.test(l))) throw new Error("links in the update");
    const out = path.join(tmp, "x");
    fs.mkdirSync(out);
    execFileSync(TAR, ["-xzf", file, "-C", out]);
    const app = path.join(out, "app");
    const pkg = readJSON(path.join(app, "package.json"), {});
    if (pkg.name !== "piraibqp" || pkg.version !== version || !fs.existsSync(path.join(app, "bin", "piraibqp.js")))
      throw new Error("the update is not the expected version");
    const dest = path.join(bundleDir, "app.new");
    fs.rmSync(dest, { recursive: true, force: true });
    fs.cpSync(app, dest, { recursive: true });
  } finally {
    tryRemove(tmp);
  }
}

/**
 * Git checkout: fetch the release tag v<version> from `remote` (GitHub by default; whatever "origin" is set to is
 * not used) and fast-forward to it: local commits that the tag does not contain are never overwritten. Then reinstall
 * the dependencies from the lockfile, without running install scripts.
 * All or nothing: node_modules is moved aside before the install, and if anything fails after the checkout moved,
 * node_modules and the old commit are put back. An error with `changed = true` means that rolling back failed too
 * (the files on disk are not in a known state: the app should stop).
 * install: true (npm ci), false (skip) or [command, ...args] (tests).
 */
export function updateCheckout(root, version, { remote = `https://github.com/${REPO}.git`, install = true } = {}) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("unexpected version");
  if (!checkoutClean(root)) throw new Error("this checkout has local changes (or git is missing): commit or stash them, then run  git pull");
  const tag = `v${version}`;
  const pkgDir = path.join(root, "piraibqp");
  const modules = path.join(pkgDir, "node_modules");
  const aside = `${modules}.old`;
  const before = git(root, ["rev-parse", "HEAD"]).trim();
  git(root, ["fetch", "--no-tags", "--quiet", remote, `refs/tags/${tag}:refs/tags/${tag}`]);
  let movedModules = false;
  try {
    git(root, ["merge", "--ff-only", "--quiet", tag]);
    if (readJSON(path.join(pkgDir, "package.json"), {}).version !== version) throw new Error(`the checkout is not at ${version} after the update`);
    if (install) {
      fs.rmSync(aside, { recursive: true, force: true });
      if (fs.existsSync(modules)) {
        fs.renameSync(modules, aside);
        movedModules = true;
      }
      const [cmd, ...args] = Array.isArray(install)
        ? install
        : [process.platform === "win32" ? "npm.cmd" : "npm", "ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund", "--loglevel=error"];
      execFileSync(cmd, args, { cwd: pkgDir, stdio: "ignore", shell: !Array.isArray(install) && process.platform === "win32", timeout: 600000 }); // fixed arguments only
    }
  } catch (e) {
    try {
      if (movedModules) {
        fs.rmSync(modules, { recursive: true, force: true }); // whatever the failed install left
        fs.renameSync(aside, modules);
      }
      git(root, ["reset", "--keep", "--quiet", before]); // the tree was clean: nothing of yours is touched
    } catch (r) {
      const err = new Error(`the update failed (${String(e.message || e).split("\n")[0]}) and could not be undone (${String(r.message || r).split("\n")[0]}). Check ${root} with git status`);
      err.changed = true;
      throw err;
    }
    throw new Error(`the update failed (${String(e.message || e).split("\n")[0]}); nothing was changed`);
  }
  if (movedModules) fs.rmSync(aside, { recursive: true, force: true });
}

/** Update this copy to info.version. Returns a message for the user. */
export async function applyUpdate(info, onProgress) {
  const kind = installKind();
  if (kind === "bundle") {
    await updateBundle(info, onProgress);
    return `Version ${info.version} is ready: it is used from the next start of piraibqp.`;
  }
  if (kind === "git") {
    onProgress?.(0.2);
    updateCheckout(checkoutRoot(), info.version);
    onProgress?.(1);
    return `Version ${info.version} is ready: it is used from the next start of piraibqp.`;
  }
  throw new Error(manualHint(info));
}

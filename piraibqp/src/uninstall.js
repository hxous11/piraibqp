// `piraibqp uninstall`: remove the program and everything it saved (settings, cache, topic lists).
// Practice papers in the save folder are never touched.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BUNDLE_DIR, dataDir, osDataDir, PKG_DIR } from "./paths.js";
import { installKind } from "./update.js";

function canWrite(dir) {
  try {
    fs.accessSync(dir, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** Folders piraibqp saved data in (only ones that exist). */
export function dataFolders() {
  const list = [process.env.PIRAIBQP_HOME, dataDir(), osDataDir(), BUNDLE_DIR ? path.join(BUNDLE_DIR, "data") : path.join(PKG_DIR, "data")];
  return [...new Set(list.filter(Boolean).map((d) => path.resolve(d)))].filter((d) => fs.existsSync(d));
}

/** 0.4 and older kept a headless Chrome in the user cache folder. */
export function oldBrowserDir() {
  const home = os.homedir();
  return process.platform === "darwin" ? path.join(home, "Library", "Caches", "piraibqp")
    : process.platform === "win32" ? path.join(process.env.LOCALAPPDATA || path.join(home, "AppData", "Local"), "piraibqp", "Cache")
    : path.join(process.env.XDG_CACHE_HOME || path.join(home, ".cache"), "piraibqp");
}

/** What `uninstall` will do, for the confirmation prompt: {kind, remove: [paths], steps: [text], manual: text|null} */
export function plan() {
  const kind = installKind();
  const remove = [...dataFolders(), oldBrowserDir()].filter((d) => fs.existsSync(d));
  const steps = [];
  let manual = null;
  if (kind === "bundle") {
    const win = process.platform === "win32";
    if (win && fs.existsSync(path.join(BUNDLE_DIR, "Uninstall.exe"))) steps.push("run the Windows uninstaller (removes the program and its Start-menu entry)");
    else if (BUNDLE_DIR === "/opt/piraibqp") manual = "Then remove the program with:  sudo apt remove piraibqp";
    else remove.push(BUNDLE_DIR);
    if (process.platform === "darwin") steps.push("remove the Terminal command /usr/local/bin/piraibqp");
  } else if (kind === "git") {
    manual = `This copy runs from a git checkout: delete ${path.dirname(PKG_DIR)} and, if you installed it with npm, run  npm uninstall -g piraibqp`;
  } else if (kind === "npm-global") {
    if (canWrite(path.dirname(PKG_DIR))) steps.push("run  npm uninstall -g piraibqp");
    else manual = `Then remove the program with:  ${process.platform === "win32" ? "" : "sudo "}npm uninstall -g piraibqp`;
  } else if (kind === "npm-local") {
    manual = "Then, in the folder you installed it in, run:  npm uninstall piraibqp";
  } else if (kind === "npx") {
    manual = "npx keeps no installed copy, so nothing else is needed.";
  }
  return { kind, remove: [...new Set(remove)], steps, manual };
}

/** Do it. Returns lines to show the user. */
export function run(p = plan()) {
  const out = [];
  for (const d of p.remove) {
    if (d === BUNDLE_DIR) continue; // last, below
    try {
      fs.rmSync(d, { recursive: true, force: true });
      out.push(`Removed ${d}`);
    } catch (e) {
      out.push(`Could not remove ${d}: ${e.code || e.message}`);
    }
  }
  if (p.kind === "bundle" && process.platform === "darwin") {
    const link = "/usr/local/bin/piraibqp";
    try {
      if (fs.lstatSync(link).isSymbolicLink() && fs.readlinkSync(link).startsWith(BUNDLE_DIR)) {
        fs.unlinkSync(link);
        out.push(`Removed ${link}`);
      }
    } catch (e) {
      if (e.code !== "ENOENT") out.push(`Could not remove ${link} (run: sudo rm ${link})`);
    }
  }
  if (p.kind === "bundle" && p.steps.some((s) => s.includes("Windows uninstaller"))) {
    // the uninstaller removes the folder this program runs from, so start it and let this process end
    spawn(path.join(BUNDLE_DIR, "Uninstall.exe"), [], { detached: true, stdio: "ignore" }).unref();
    out.push("Started the Windows uninstaller: follow its window to finish.");
  } else if (p.remove.includes(BUNDLE_DIR)) {
    try {
      fs.rmSync(BUNDLE_DIR, { recursive: true, force: true });
      out.push(`Removed ${BUNDLE_DIR}`);
    } catch (e) {
      out.push(`Could not remove ${BUNDLE_DIR}: ${e.code || e.message} (delete the folder yourself)`);
    }
  }
  if (p.kind === "npm-global" && p.steps.length) {
    const r = spawnSync(process.platform === "win32" ? "npm.cmd" : "npm", ["uninstall", "-g", "piraibqp"], {
      stdio: "inherit",
      shell: process.platform === "win32", // fixed arguments only
    });
    out.push(r.status === 0 ? "Removed the npm package" : "npm uninstall failed: run  npm uninstall -g piraibqp");
  }
  if (p.manual) out.push(p.manual);
  return out;
}

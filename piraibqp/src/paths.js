// Where piraibqp keeps its index, cached PDFs and settings.
// PIRAIBQP_HOME wins; otherwise <package>/data when writable (what a normal npm install gives), or for
// the standalone installers <install folder>/data (outside app/, so updates that replace app/ keep it);
// falling back to the per-user data folder of the OS.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { rename, tryRemove } from "./files.js";

export const PKG_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
/** Installed from a standalone installer: <folder>/runtime + <folder>/app (this package). */
export const BUNDLE_DIR = fs.existsSync(path.join(PKG_DIR, "..", "runtime")) && path.basename(PKG_DIR) === "app" ? path.dirname(PKG_DIR) : null;

function writable(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.accessSync(dir, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

export function osDataDir() {
  const home = os.homedir();
  if (process.platform === "darwin") return path.join(home, "Library", "Application Support", "piraibqp");
  if (process.platform === "win32") return path.join(process.env.APPDATA || path.join(home, "AppData", "Roaming"), "piraibqp");
  return path.join(process.env.XDG_DATA_HOME || path.join(home, ".local", "share"), "piraibqp");
}

let cached;
export function dataDir() {
  if (cached) return cached;
  const local = BUNDLE_DIR ? path.join(BUNDLE_DIR, "data") : path.join(PKG_DIR, "data");
  const candidates = [process.env.PIRAIBQP_HOME, local, osDataDir()].filter(Boolean);
  cached = candidates.find(writable) || osDataDir();
  return cached;
}

export const sub = (...parts) => {
  const p = path.join(dataDir(), ...parts);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  return p;
};

export function readJSON(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

export function writeJSON(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value));
  try {
    rename(tmp, file);
  } catch (e) {
    tryRemove(tmp);
    throw e;
  }
}

const DEFAULT_SETTINGS = {
  outDir: path.join(os.homedir(), "Documents", "IB practice papers"),
  answerKey: "appended",
  writingSpace: true, // boxed dotted lines, 2 per mark
  spacePer: "part", // "part": after each marked part, (a), (b)(i)...; "question": after the whole question
  cacheLimitMB: 500, // downloaded PDFs kept for reuse (least recently used are removed first)
  readAhead: true, // web app: read a subject's papers in the background to count the questions on each topic
  avoidRepeats: true, // repeat check: questions from papers of the last 14 days are used only when there are not enough others
};
export const CACHE_LIMITS = [200, 500, 1000, 2000];

export function settings() {
  const saved = readJSON(sub("settings.json"), {});
  const s = { ...DEFAULT_SETTINGS, ...(saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {}) };
  delete s.cacheMB; // 0.5 and older saved every default; the old 200 MB cap is replaced by cacheLimitMB
  if (!CACHE_LIMITS.includes(s.cacheLimitMB)) s.cacheLimitMB = DEFAULT_SETTINGS.cacheLimitMB;
  if (!["part", "question"].includes(s.spacePer)) s.spacePer = DEFAULT_SETTINGS.spacePer;
  if (typeof s.outDir !== "string" || !s.outDir.trim()) s.outDir = DEFAULT_SETTINGS.outDir;
  if (typeof s.avoidRepeats !== "boolean") s.avoidRepeats = DEFAULT_SETTINGS.avoidRepeats;
  if (typeof s.readAhead !== "boolean") s.readAhead = DEFAULT_SETTINGS.readAhead;
  return s;
}

/** Only what was changed is saved, so new defaults reach people who never touched a setting. */
export function saveSettings(patch) {
  const saved = readJSON(sub("settings.json"), {});
  const base = saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
  delete base.cacheMB;
  writeJSON(sub("settings.json"), { ...base, ...patch });
}

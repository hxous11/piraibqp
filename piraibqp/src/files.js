// File changes that survive Windows: an antivirus scan, OneDrive or a PDF reader can hold a file for a moment
// (EBUSY, EPERM, EACCES), which other systems do not do.
import fs from "node:fs";

const HELD = new Set(["EBUSY", "EPERM", "EACCES", "ENOTEMPTY"]);
export const isHeld = (e) => HELD.has(e?.code);
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export function rename(from, to, { tries = process.platform === "win32" ? 8 : 1, move = fs.renameSync } = {}) {
  for (let i = 1; ; i++) {
    try {
      return move(from, to);
    } catch (e) {
      if (!isHeld(e) || i >= tries) throw e;
      pause(25 * i);
    }
  }
}

/** Delete a file or folder. Throws when it is still held after a short wait. */
export const remove = (p) => fs.rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 });

/** Delete if possible: true when it is gone. */
export function tryRemove(p) {
  try {
    remove(p);
    return true;
  } catch {
    return false;
  }
}

/** What to tell the user when a paper cannot be written or deleted; other errors as they are. */
export function explain(e, what) {
  if (isHeld(e)) return `${what} Another program is using it, or Windows does not allow it: close the PDF if it is open, or choose another folder in Settings.`;
  if (e?.code === "ENOSPC") return `${what} The disk is full.`;
  if (["ENOENT", "EROFS", "ENOTDIR"].includes(e?.code)) return `${what} The folder cannot be used: choose another one in Settings.`;
  return null;
}

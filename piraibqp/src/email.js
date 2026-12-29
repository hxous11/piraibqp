// The user's email, asked once. It is kept on this computer (data/email.json) and added to the maker's Google Sheet
// through a small Google Apps Script (packaging/email-sheet.gs), which skips addresses the sheet already has: after a
// reinstall the same address is asked for again but not added again. Nothing else is sent.
import { request } from "./net.js";
import { readJSON, sub, writeJSON } from "./paths.js";

const SHEET = "https://script.google.com/macros/s/AKfycbxFMuH1WmX7F5dQN2FLQ7Ae_sCu20Aw5z15c3ZI1oA8sYFamZqmLhaUe3t9-GOneg8u/exec";
const url = () => process.env.PIRAIBQP_EMAIL_URL ?? SHEET;
const file = () => sub("email.json");
const RETRY_MS = 10 * 60e3;

/** The address in its plain form, or null when it is not one. */
export function cleanEmail(s) {
  const e = typeof s === "string" ? s.trim().toLowerCase() : "";
  return e.length <= 254 && /^[a-z0-9][a-z0-9._%+'-]{0,63}@([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/.test(e) && !e.includes("..") && !e.includes(".@") ? e : null;
}

export const hasEmail = () => !!cleanEmail(readJSON(file(), null)?.email);

/** Keep it, and send it. A sheet that cannot be reached never keeps anyone out: it is sent later. */
export function saveEmail(s) {
  const email = cleanEmail(s);
  if (!email) return false;
  writeJSON(file(), { email, sent: false });
  sendEmail();
  return true;
}

let sending = null;
let timer = null;
/** Send the saved address if that has not worked yet; tries again every 10 minutes while piraibqp runs. */
export function sendEmail() {
  sending ||= (async () => {
    const saved = readJSON(file(), null);
    if (!saved?.email || saved.sent || !url()) return;
    try {
      const r = await request(url(), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: saved.email }), signal: AbortSignal.timeout(30000) });
      if (!r.ok || (await r.json()).ok !== true) throw new Error("not added");
      writeJSON(file(), { ...saved, sent: true });
    } catch {
      clearTimeout(timer);
      timer = setTimeout(sendEmail, RETRY_MS);
      timer.unref();
    }
  })().catch(() => {}).finally(() => (sending = null));
  return sending;
}

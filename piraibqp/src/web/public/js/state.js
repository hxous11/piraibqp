// What the screens share, and the form for each subject: kept on the server, so it is still there after a restart.
import { api } from "./api.js";

export const S = {
  version: "",
  settings: null,
  update: null,
  subjects: null,
  views: {}, // slug -> what the server says about a subject (levels, paper types, topics)
  draft: { marks: 30, recent: [], forms: {} }, // forms: slug -> {level, types, topics, skills, minutes}
};

export function loadDraft(d) {
  if (!d || typeof d !== "object") return;
  if (d.forms) Object.assign(S.draft, d);
  else {
    // before 0.8.3: one form, for one subject
    if (Number.isInteger(d.marks)) S.draft.marks = d.marks;
    if (typeof d.subject === "string") setForm(d.subject, d);
  }
}

let timer;
export function saveDraft() {
  clearTimeout(timer);
  timer = setTimeout(() => api("draft", { method: "PUT", body: S.draft }).catch(() => {}), 400);
}

export function formOf(slug) {
  return (S.draft.forms[slug] ||= { level: "HL", types: null, topics: [], skills: ["reading"], minutes: null });
}

function setForm(slug, r) {
  const level = Array.isArray(r.level) ? (r.level.includes("HL") || !r.level.length ? "HL" : "SL") : r.level === "SL" ? "SL" : "HL";
  S.draft.forms[slug] = { level, types: r.types || null, topics: r.topics || [], skills: r.skills?.length ? r.skills : ["reading"], minutes: r.minutes && r.minutes !== r.marks * 2 ? r.minutes : null };
  used(slug);
}

/** Put a paper's request back into the form ("Build similar"); returns the address of the form. */
export function useRequest(r) {
  setForm(r.subject, r);
  S.draft.marks = r.marks;
  saveDraft();
  return `#/new/${encodeURIComponent(r.subject)}`;
}

/** This subject goes first under "Used recently". */
export function used(slug) {
  S.draft.recent = [slug, ...S.draft.recent.filter((x) => x !== slug)].slice(0, 3);
}

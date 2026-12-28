// Papers being built and built: the latest state of each, and following one while it is built.
import { api } from "./api.js";

export const jobs = {}; // id -> latest state
export const isBusy = (j) => j?.status === "running" || j?.status === "queued";

/** Follow a build: onChange(job) at every step, onOffline() when the server went away. Returns a stop function. */
export function follow(id, onChange, onOffline) {
  let es = null;
  let timer = null;
  let stopped = false;
  const open = () => {
    es = new EventSource(`/api/jobs/${id}/events`);
    es.onmessage = (e) => {
      jobs[id] = JSON.parse(e.data);
      if (!isBusy(jobs[id])) es.close();
      onChange(jobs[id]);
    };
    es.onerror = () => {
      es.close();
      retry(0);
    };
  };
  // the server went away (stopped, restarted): keep asking until it answers, then show where the build is
  const retry = (n) => {
    if (stopped) return;
    api(`jobs/${id}`).then((j) => {
      if (stopped) return;
      jobs[id] = j;
      if (isBusy(j)) open();
      onChange(j);
    }).catch((e) => {
      if (stopped) return;
      if (e.status === 404) return onChange((jobs[id] = { id, status: "missing", error: e.message }));
      if (n === 1) onOffline();
      timer = setTimeout(() => retry(n + 1), Math.min(10000, 1500 * (n + 1)));
    });
  };
  open();
  return () => {
    stopped = true;
    clearTimeout(timer);
    es?.close();
  };
}

export function cancelIfBusy(id) {
  if (!isBusy(jobs[id])) return;
  delete jobs[id];
  api(`jobs/${id}/cancel`, { method: "POST" }).catch(() => {});
}

/** "Physics HL · Paper 1A · Rigid body mechanics" -> ["Physics HL", "Paper 1A, Rigid body mechanics"] */
export function titleOf(j) {
  const [head, ...rest] = (j.title || "Paper").split(" · ");
  return [head, rest.join(", ") || (j.title ? "Every topic" : "")];
}

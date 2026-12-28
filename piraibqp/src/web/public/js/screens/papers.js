// My papers: everything built here, the unfinished ones first.
import { api } from "../api.js";
import { ask, button, choices, fill, h, plural, toast, when } from "../dom.js";
import { isBusy, titleOf } from "../jobs.js";
import { useRequest } from "../state.js";

const nameOf = (j) => titleOf(j)[0].replace(/ (SL\+HL|HL|SL)$/, "");

export function mount(root) {
  let all = null;
  let subject = null;
  let gone = false;
  let timer = null;
  const filter = h("div", {});
  const body = h("div", {}, h("p", { class: "muted" }, "Loading…"));
  root.append(h("div", { class: "page" }, h("div", { class: "page-head" }, h("h1", {}, "My papers"), h("a", { class: "btn primary", href: "#/" }, "New paper")), filter, body));

  async function load() {
    clearTimeout(timer);
    try {
      all = await api("jobs");
      if (gone) return;
      draw();
      if (all.some(isBusy)) timer = setTimeout(load, 2000);
    } catch (e) {
      if (!gone) fill(body, h("p", { class: "error" }, e.message));
    }
  }

  async function remove(j) {
    const pdf = j.files.some((f) => f.exists);
    if (pdf && !(await ask("Delete this paper?", `${j.files.map((f) => f.name).join(" and ")} is deleted from your papers folder too. This cannot be undone.`, "Delete"))) return;
    await api(`jobs/${j.id}`, { method: "DELETE" }).then(() => toast("Deleted."), (e) => toast(e.message));
    load();
  }

  function row(j) {
    const [head, rest] = titleOf(j);
    const state = isBusy(j) ? `Building, ${Math.round((j.progress || 0) * 100)}%` : j.status === "failed" ? j.error || "Could not be built" : j.status === "interrupted" ? "Stopped when piraibqp was closed" : plural(j.questions.length, "question");
    const main = j.status === "interrupted" || j.status === "failed"
      ? button("btn", j.status === "failed" ? "Try again" : "Resume", () => api(`jobs/${j.id}/resume`, { method: "POST" }).then(() => (location.hash = `#/paper/${j.id}`), (e) => toast(e.message)))
      : h("a", { class: "btn", href: `#/paper/${j.id}`, "aria-label": `Open ${j.title || "this build"}` }, isBusy(j) ? "Watch" : "Open");
    return h("li", {},
      h("div", { class: "about" }, h("a", { class: "name", href: `#/paper/${j.id}` }, head), h("span", { class: "muted small" }, [rest, state].filter(Boolean).join(". "))),
      h("span", { class: "nowrap" }, plural(j.status === "done" ? j.marks : j.request.marks, "mark")),
      h("span", { class: "muted nowrap date" }, when(j.created)),
      h("div", { class: "acts" }, main,
        isBusy(j) ? null : h("a", { class: "link", href: `#/new/${encodeURIComponent(j.request.subject)}`, onClick: () => useRequest(j.request) }, "Build similar"),
        isBusy(j) ? null : button("link muted", "Delete", () => remove(j), { "aria-label": `Delete ${j.title || "this build"}` })));
  }

  function draw() {
    const names = new Map(all.filter((j) => j.title).map((j) => [j.request.subject, nameOf(j)]));
    if (!names.has(subject)) subject = null;
    fill(filter, names.size > 1 ? choices("Subject", [[null, "All"], ...names], subject, (v) => ((subject = v), draw())) : null);
    const shown = all.filter((j) => !subject || j.request.subject === subject);
    if (!shown.length) return fill(body, h("p", { class: "muted" }, "Papers you build appear here."));
    const part = (title, l) => l.length ? h("section", { class: "block" }, h("h2", { class: "label" }, title), h("ul", { class: "papers" }, l.map(row))) : null;
    fill(body, part("Not finished", shown.filter((j) => j.status !== "done")), part("Ready", shown.filter((j) => j.status === "done")));
  }
  load();
  return () => {
    gone = true;
    clearTimeout(timer);
  };
}

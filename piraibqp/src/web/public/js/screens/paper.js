// A paper: the steps while it is built, then its questions beside the PDF.
import { api } from "../api.js";
import { button, fill, h, plural, toast } from "../dom.js";
import { follow, isBusy, jobs, titleOf } from "../jobs.js";
import { createReader } from "../reader.js";
import { S, useRequest } from "../state.js";

const STEPS = ["Opening the subject", "Finding questions", "Getting the pages and markschemes", "Laying out the PDF"];
const SHOW = 3; // swap choices shown at a time

export function mount(root, id) {
  let stop = null;
  let view = null; // the view shown now: {kind, update(job), close()}
  let gone = false;

  function show(j) {
    if (gone) return;
    const kind = isBusy(j) ? "building" : j.status === "done" ? "done" : "stopped";
    if (view?.kind !== kind) {
      view?.close?.();
      root.replaceChildren();
      view = { kind, ...(kind === "building" ? building(root, j) : kind === "done" ? finished(root, j) : stopped(root, j, start)) };
    }
    view.update?.(j);
  }
  function start(j) {
    stop?.();
    jobs[id] = j;
    show(j);
    if (isBusy(j)) stop = follow(id, show, () => view?.offline?.());
  }
  fill(root, h("p", { class: "page muted" }, "Loading…"));
  api(`jobs/${id}`).then((j) => !gone && start(j)).catch((e) => !gone && fill(root, h("div", { class: "page" }, h("h1", {}, "Paper not found"), h("p", { class: "muted" }, e.message), h("a", { class: "btn", href: "#/papers" }, "My papers"))));
  return () => {
    gone = true;
    stop?.();
    view?.close?.();
  };
}

const change = (r) => h("a", { class: "btn", href: `#/new/${encodeURIComponent(r.subject)}`, onClick: () => useRequest(r) }, "Cancel and change");

function building(root, j) {
  const what = h("p", { class: "muted" });
  const bar = h("div", { class: "bar", role: "progressbar", "aria-label": "Build progress", "aria-valuemin": 0, "aria-valuemax": 100 }, h("span", {}));
  const detail = h("p", { class: "muted small" });
  const under = h("div", { class: "under" }, bar, detail);
  const steps = STEPS.map((t) => h("li", {}, h("span", { class: "dot", "aria-hidden": "true" }), h("div", {}, h("span", { class: "t" }, t))));
  fill(root, h("div", { class: "page narrow" }, h("h1", {}, "Building your paper"), what, h("ol", { class: "steps" }, steps),
    h("div", { class: "row-actions" }, change(j.request)),
    h("p", { class: "muted small" }, "You can look at My papers while this runs. Going back to New paper cancels it, and nothing of it is kept.")));
  return {
    update(x) {
      const [head, rest] = titleOf(x);
      what.textContent = [x.title ? head : null, `${x.request.marks} marks`, x.title ? rest : null].filter(Boolean).join(", ");
      steps.forEach((li, i) => {
        li.className = i < x.step ? "past" : i === x.step ? "now" : "";
        if (i === x.step) li.setAttribute("aria-current", "step"), li.lastChild.append(under);
        else li.removeAttribute("aria-current");
      });
      const p = Math.round((x.progress || 0.02) * 100);
      bar.firstChild.style.width = `${p}%`;
      bar.setAttribute("aria-valuenow", p);
      detail.textContent = x.status === "queued" ? "Waiting for the build before it" : x.detail || "";
    },
    offline: () => (detail.textContent = "piraibqp is not answering. Start it again: this build will be here."),
  };
}

function stopped(root, j, start) {
  const failed = j.status === "failed";
  const missing = j.status === "missing" || j.status === "cancelled";
  const error = h("p", { class: "error small", role: "alert" });
  const again = button("btn primary", failed ? "Try again" : "Resume", () => api(`jobs/${j.id}/resume`, { method: "POST" }).then(start).catch((e) => fill(error, e.message)));
  fill(root, h("div", { class: "page narrow" },
    h("h1", {}, missing ? "This paper was cancelled" : failed ? "The paper could not be built" : "This build was stopped"),
    h("p", { class: "muted" }, j.error || (missing ? "Nothing of it was kept." : "piraibqp was closed while it was building. It can carry on: papers already read are kept.")),
    h("div", { class: "row-actions" }, missing ? h("a", { class: "btn primary", href: "#/" }, "New paper") : [again, h("a", { class: "btn", href: `#/new/${encodeURIComponent(j.request.subject)}`, onClick: () => useRequest(j.request) }, "Change the paper")]), error));
  return {};
}

function finished(root, first) {
  let j = first;
  let open = null; // the question being swapped
  let working = false;
  const reader = createReader();
  const id = j.id;
  const facts = h("p", { class: "muted" });
  const files = h("div", { class: "row-actions" });
  const notes = h("ul", { class: "notes" });
  const undo = button("link", "Undo last swap", () => run(() => api(`jobs/${id}/undo`, { method: "POST" }), "The last swap was undone."));
  const items = h("ol", { class: "questions" });
  const [head, rest] = titleOf(j);
  fill(root, h("div", { class: "paper" },
    h("section", { class: "side" },
      h("a", { class: "small back", href: "#/papers" }, "All papers"),
      h("h1", {}, head), h("p", { class: "topics-line" }, rest), facts, files, notes,
      h("div", { class: "list-head" }, h("h2", {}, "Questions"), undo), items),
    reader.el));

  async function run(call, done) {
    if (working) return;
    working = true;
    root.classList.add("working");
    toast("Making the PDF again…");
    try {
      const next = await call();
      open = null;
      jobs[id] = j = next;
      toast(done);
      draw();
      await reader.show(j);
      return true;
    } catch (e) {
      toast(e.message);
    } finally {
      working = false;
      root.classList.remove("working");
    }
  }

  function swapPanel(q) {
    const body = h("div", { class: "options" }, h("p", { class: "muted small" }, "Looking for other questions…"));
    const panel = h("div", { class: "swap" }, h("div", { class: "swap-head" }, h("strong", { class: "small" }, `Swap question ${q.num} for`), button("link", "Keep it", () => ((open = null), draw()))), body);
    api(`jobs/${id}/options?num=${q.num}`).then((all) => {
      if (!all.length) return fill(body, h("p", { class: "muted small" }, "There is no other matching question for this place."));
      body.replaceChildren();
      const more = button("link", "Show more", () => next());
      let at = 0;
      const next = () => {
        for (const o of all.slice(at, at + SHOW)) {
          const src = `/api/jobs/${id}/question?id=${encodeURIComponent(o.id)}&w=800`;
          const pic = h("div", { class: "pic", tabindex: "0", role: "region", "aria-label": `Preview of ${o.ref}` }, h("img", { alt: `${o.ref}, ${o.sub}`, src, onError: (e) => e.target.replaceWith(h("p", { class: "muted small" }, "The preview could not be loaded.")) }));
          body.insertBefore(h("div", { class: "option" }, h("div", { class: "option-head small" }, h("span", {}, o.ref, h("br"), h("span", { class: "muted" }, o.sub)), h("span", { class: "muted nowrap" }, plural(o.marks, "mark"))), pic,
            button("btn", "Use this one", () => run(() => api(`jobs/${id}/swap`, { method: "POST", body: { num: q.num, id: o.id } }), `Question ${q.num} was swapped.`).then((ok) => ok && reader.goTo(q.num)))), more);
        }
        at += SHOW;
        more.hidden = at >= all.length;
      };
      body.append(more);
      next();
    }).catch((e) => fill(body, h("p", { class: "error small" }, e.message)));
    return panel;
  }

  function draw() {
    facts.textContent = [plural(j.marks, "mark"), `${j.minutes || j.request.minutes} minutes`, plural(j.questions.length, "question")].join(", ");
    const [pdf, key] = j.files;
    const file = (f) => `/api/jobs/${id}/file?i=${f.index}`;
    fill(files,
      pdf?.exists ? h("a", { class: "btn primary", href: file(pdf), download: pdf.name }, "Download PDF") : h("span", { class: "error small" }, "The PDF is no longer in its folder."),
      key?.exists ? h("a", { class: "btn", href: file(key), download: key.name }, "Answer key") : null,
      h("a", { class: "btn", href: `#/new/${encodeURIComponent(j.request.subject)}`, onClick: () => useRequest(j.request) }, "Build similar"));
    files.title = pdf?.exists ? `Saved as ${pdf.name} in ${S.settings?.outDir || "your papers folder"}` : "";
    fill(notes, j.warnings.map((w) => h("li", {}, w)));
    undo.hidden = !j.canUndo;
    fill(items, j.questions.map((q) => {
      const text = [q.sub || (q.mcq ? "Multiple choice" : "Question"), h("br"), h("span", { class: "muted small" }, `${q.ref.replaceAll(" · ", ", ")}, ${plural(q.marks, "mark")}`)];
      return h("li", {}, h("div", { class: "q" }, h("span", { class: "num" }, q.num),
        j.where?.q?.[q.num] ? h("button", { type: "button", class: "goto", title: "Show it in the paper", onClick: () => reader.goTo(q.num) }, text) : h("span", { class: "goto" }, text),
        button("link", "Swap", () => ((open = open === q.num ? null : q.num), draw()), { "aria-label": `Swap question ${q.num}`, "aria-expanded": String(open === q.num) })),
        open === q.num ? swapPanel(q) : null);
    }));
  }
  draw();
  reader.show(j);
  return { close: () => reader.close() };
}

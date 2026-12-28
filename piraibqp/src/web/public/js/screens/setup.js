// New paper, second step: level, topics, length and paper types, all on one screen, with how many marks of
// questions there are for the choice.
import { api } from "../api.js";
import { button, fill, h, plural } from "../dom.js";
import { formOf, S, saveDraft, used } from "../state.js";

const MAX = 150;
const SIZES = [30, 45, 60, 90];

export function mount(root, slug) {
  const page = h("div", { class: "page wide" });
  root.append(page);
  const ctx = { gone: false, timer: null };
  open(page, slug, ctx);
  return () => {
    ctx.gone = true;
    clearTimeout(ctx.timer);
  };
}

async function open(page, slug, ctx) {
  const known = S.subjects?.find((s) => s.slug === slug)?.name;
  const back = () => h("a", { href: "#/" }, "Change subject");
  fill(page, h("div", { class: "page-head start" }, h("h1", {}, known || "New paper"), back()), h("p", { class: "muted" }, "Reading the list of papers and the guide. The first time can take a moment."));
  let v;
  try {
    v = await api(`subjects/${encodeURIComponent(slug)}`); // also starts counting its questions
  } catch (e) {
    if (!ctx.gone) fill(page, h("div", { class: "page-head start" }, h("h1", {}, known || "New paper"), back()), h("p", { class: "error" }, e.message), button("btn", "Try again", () => open(page, slug, ctx)));
    return;
  }
  if (!ctx.gone) form(page, v, back(), ctx);
}

function form(page, v, back, ctx) {
  const f = formOf(v.slug);
  if (v.levels.length === 1) f.level = v.levels[0];
  used(v.slug);
  saveDraft();

  // ---------- what is chosen
  const levelKey = () => (!v.levels.length ? "HL+SL" : f.level);
  const types = () => v.types[levelKey()] || [];
  const chosenTypes = () => {
    const all = types().map((t) => t.value);
    const got = (f.types || all).filter((t) => all.includes(t));
    return got.length ? got : all;
  };
  const shown = (s) => levelKey() !== "SL" || !s.hl;
  const subs = v.groups.flatMap((g) => g.subs);
  const chosen = () => subs.filter((s) => shown(s) && f.topics.includes(s.id));
  const marks = () => S.draft.marks;
  const minutes = () => f.minutes || marks() * 2;
  const request = () => ({
    subject: v.slug, level: levelKey() === "HL+SL" ? ["HL", "SL"] : [f.level], marks: marks(), minutes: minutes(),
    types: chosenTypes().length < types().length ? chosenTypes() : null, topics: chosen().map((s) => s.id), skills: v.acq ? f.skills : [],
  });
  const change = (count = true) => {
    saveDraft();
    refresh();
    if (count) countSoon();
  };

  // ---------- level
  const levels = v.levels.length > 1
    ? h("div", { class: "segments", role: "group", "aria-label": "Level" }, ["HL", "SL"].map((l) => button("", l, () => ((f.level = l), drawTypes(), change()), { "data-level": l, title: l === "HL" ? "The whole course: HL and SL papers, every topic" : "SL papers and SL topics only" })))
    : v.levels.length ? h("span", { class: "muted" }, `${v.levels[0]} only`) : null;

  // ---------- topics
  const supplyOf = new Map(); // topic or skill id -> where its marks are shown
  const row = (id, on, toggle, ...text) => {
    const n = h("span", { class: "marks muted" });
    supplyOf.set(id, n);
    const box = h("input", { type: "checkbox", checked: on, onChange: toggle });
    return { box, el: h("label", { class: "topic" }, box, ...text, n) };
  };
  const setTopics = (ids, on) => {
    f.topics = on ? [...new Set([...f.topics, ...ids])] : f.topics.filter((id) => !ids.includes(id));
    change();
  };
  const groups = v.groups.map((g) => {
    const rows = g.subs.map((s) => ({ s, ...row(s.id, false, (e) => setTopics([s.id], e.target.checked), s.code ? h("span", { class: "code muted" }, s.code) : null, h("span", { class: "name" }, s.name)) }));
    const all = button("link", "Select all", () => {
      const open = rows.filter((r) => shown(r.s));
      setTopics(open.map((r) => r.s.id), !open.every((r) => r.box.checked));
    });
    const long = g.code && g.code.length > 2;
    return { rows, all, el: h("section", { class: "topic-group" }, h("div", { class: "topic-head" }, h("h3", {}, g.code ? h("span", { class: long ? "over muted" : "muted" }, `${g.code} `) : null, g.name), all), rows.map((r) => r.el)) };
  });
  const picked = h("span", { class: "muted small", "aria-live": "polite" });
  const clear = button("link", "Clear all", () => setTopics([...f.topics], false));
  const find = h("input", { type: "search", id: "find", placeholder: "Find a topic", "aria-label": "Find a topic", autocomplete: "off", onInput: () => refresh() });
  const none = h("p", { class: "muted", hidden: true }, "No topic matches.");
  const skills = [["reading", "Reading", "a text with its questions"], ["writing", "Writing", "a writing task with lined space"]].map(([k, name, hint]) => ({ k, ...row(k, f.skills.includes(k), (e) => {
    const next = e.target.checked ? [...f.skills, k] : f.skills.filter((x) => x !== k);
    if (next.length) f.skills = ["reading", "writing"].filter((x) => next.includes(x));
    change();
  }, h("span", { class: "name" }, name, h("br"), h("span", { class: "muted small" }, hint))) }));
  const topics = v.acq
    ? h("section", { class: "topics" }, h("div", { class: "topics-head" }, h("h2", {}, "What to practise")), skills.map((s) => s.el), h("p", { class: "muted small gap" }, "Listening papers are left out: there is no audio for them."))
    : !groups.length
      ? h("section", { class: "topics" }, h("h2", {}, "Topics"), h("p", { class: "muted" }, "The topics of this subject could not be read from its guide, so questions come from the whole course."))
      : h("section", { class: "topics" }, h("div", { class: "topics-head" }, h("h2", {}, "Topics"), find, h("span", { class: "spacer" }), picked, clear), h("div", { class: "topic-columns" }, groups.map((g) => g.el)), none);

  // ---------- the paper
  const setMarks = (n) => {
    S.draft.marks = n;
    f.minutes = null;
    other.value = SIZES.includes(n) ? "" : n;
    change(false);
  };
  const sizes = SIZES.map((n) => button("choice", String(n), () => setMarks(n), { "aria-label": `${n} marks` }));
  const other = h("input", { class: "choice other", type: "number", inputmode: "numeric", min: 5, max: MAX, placeholder: "Other", "aria-label": "Another number of marks", value: SIZES.includes(marks()) ? "" : String(marks()),
    onInput: (e) => {
      const n = Number(e.target.value);
      if (Number.isInteger(n) && n >= 1 && n <= MAX) (S.draft.marks = n), (f.minutes = null), change(false);
    },
    onBlur: (e) => {
      const n = Math.round(Number(e.target.value));
      if (e.target.value) setMarks(Math.min(MAX, Math.max(5, n || 30)));
    } });
  const time = h("input", { class: "inline-num", id: "minutes", type: "number", inputmode: "numeric", min: 1, max: 600, "aria-label": "Minutes",
    onChange: (e) => {
      const n = Math.round(Number(e.target.value));
      f.minutes = n > 0 && n <= 1000 && n !== marks() * 2 ? n : null;
      change(false);
    } });
  const total = h("span", {});
  const typeRows = h("div", {});
  const drawTypes = () => {
    const all = types();
    if (all.length < 2) return fill(typeRows, null);
    fill(typeRows, h("h3", {}, "Questions from"), all.map((t) => h("label", { class: "check" },
      h("input", { type: "checkbox", checked: chosenTypes().includes(t.value), onChange: (e) => {
        const next = new Set(chosenTypes());
        e.target.checked ? next.add(t.value) : next.delete(t.value);
        if (!next.size) return (e.target.checked = true); // one at least
        f.types = next.size === all.length ? null : all.map((x) => x.value).filter((x) => next.has(x));
        change();
      } }),
      h("span", { class: "name" }, t.label, t.booklet ? h("span", { class: "muted small" }, ` with ${t.booklet}`) : null), h("span", { class: "muted small" }, t.years))));
  };
  const supply = h("div", { class: "supply", role: "status" });
  const go = button("btn primary big", "Build", async () => {
    go.disabled = true;
    fill(error, null);
    try {
      const j = await api("jobs", { method: "POST", body: request() });
      location.hash = `#/paper/${j.id}`;
    } catch (e) {
      fill(error, e.message);
      go.disabled = false;
      error.scrollIntoView({ block: "center" });
    }
  });
  const error = h("p", { class: "error small", role: "alert" });
  const st = S.settings;
  const extras = [{ appended: "Answer key at the end", separate: "Answer key as a separate PDF", none: "No answer key" }[st.answerKey], v.acq ? null : !st.writingSpace ? "no lines to write on" : "lines to write on"].filter(Boolean).join(", ");
  const panel = h("aside", { class: "panel", "aria-label": "Your paper" },
    h("h2", {}, "Your paper"),
    h("div", {}, h("h3", {}, "Length in marks"), h("div", { class: "choices" }, sizes, other), h("p", { class: "muted small gap" }, total, ", ", time, " minutes")),
    typeRows, supply, go, error,
    h("p", { class: "muted small" }, `${extras}. `, h("a", { href: "#/settings" }, "Change")));

  drawTypes();
  fill(page, h("div", { class: "page-head start" }, h("h1", {}, v.name), back, levels), h("div", { class: "setup" }, topics, panel));

  // ---------- how many questions there are
  let have = null;
  let asked = 0;
  async function countNow() {
    clearTimeout(ctx.timer);
    const mine = ++asked;
    try {
      const got = await api(`subjects/${encodeURIComponent(v.slug)}/supply`, { method: "POST", body: request() });
      if (ctx.gone || mine !== asked) return;
      have = got;
      refresh();
      if (got.reading) ctx.timer = setTimeout(countNow, 3000);
    } catch {
      if (!ctx.gone && mine === asked) ctx.timer = setTimeout(countNow, 8000);
    }
  }
  function countSoon() {
    clearTimeout(ctx.timer);
    asked++;
    ctx.timer = setTimeout(countNow, 150);
  }

  function drawSupply() {
    if (!have || (!have.read && !have.reading)) {
      supply.hidden = !have?.error;
      return fill(supply, have?.error ? h("p", { class: "small" }, "The past-papers website is not answering, so questions cannot be counted now.") : null);
    }
    supply.hidden = false;
    const { done } = have;
    const enough = have.marks >= marks();
    const bar = h("div", { class: "bar", "aria-hidden": "true" }, h("span", {}));
    bar.firstChild.style.width = `${Math.min(100, Math.round((have.marks / marks()) * 100))}%`;
    const progress = have.reading ? h("p", { class: "muted small" }, `Counting questions: ${have.read} of ${have.total} papers read. You can build now.`)
      : done ? null : h("p", { class: "muted small" }, `Counted in ${have.read} of ${have.total} papers.${have.error ? " The past-papers website stopped answering." : " Building looks for more."}`);
    const fit = Math.floor(have.marks / 5) * 5;
    fill(supply,
      h("strong", {}, enough ? "Enough questions" : done ? "Not enough questions" : `${have.marks} marks found so far`), bar,
      h("p", { class: "small" }, enough ? `${have.marks} marks to choose from.` : done ? `There are ${have.marks} marks for this choice. You asked for ${marks()}. Add a topic or make it shorter.` : `You asked for ${marks()}.`),
      progress,
      done && !enough && fit >= 5 ? button("btn", `Make it ${fit} marks`, () => setMarks(fit)) : null);
  }

  function refresh() {
    for (const b of levels?.querySelectorAll?.("[data-level]") || []) b.setAttribute("aria-pressed", String(b.dataset.level === f.level));
    const q = find.value.trim().toLowerCase();
    let any = false;
    for (const g of groups) {
      let visible = 0;
      for (const r of g.rows) {
        r.box.checked = f.topics.includes(r.s.id);
        r.el.hidden = !shown(r.s) || (!!q && !`${r.s.code} ${r.s.name}`.toLowerCase().includes(q));
        if (!r.el.hidden) visible++;
      }
      const open = g.rows.filter((r) => shown(r.s));
      g.all.textContent = open.length && open.every((r) => r.box.checked) ? "Clear" : "Select all";
      g.all.hidden = !!q;
      g.el.hidden = !visible;
      any ||= visible > 0;
    }
    none.hidden = any;
    for (const s of skills) s.box.checked = f.skills.includes(s.k);
    const n = chosen().length;
    picked.textContent = n ? `${plural(n, "topic")} chosen` : "None chosen: uses the whole course";
    clear.hidden = !n;
    for (const [id, el] of supplyOf) el.textContent = have?.read ? plural(have.topics[id] || 0, "mark") : "";
    sizes.forEach((b, i) => b.setAttribute("aria-pressed", String(SIZES[i] === marks())));
    other.classList.toggle("on", !SIZES.includes(marks()));
    total.textContent = plural(marks(), "mark");
    if (document.activeElement !== time) time.value = String(minutes());
    go.textContent = `Build ${marks()}-mark paper`;
    drawSupply();
  }
  refresh();
  countNow();
}

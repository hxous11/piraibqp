// piraibqp in the browser: build a paper from one sentence, review it, keep a library.
// No framework: state → render() rebuilds the page; text from the site is always set as text, never as HTML.

const app = document.getElementById("app");

// ---------- helpers
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === "class") el.className = v;
    else if (k === "style") el.style.cssText = v; // CSSOM: allowed by the page's content security policy
    else if (k in el && typeof v !== "string") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}
/** append, skipping null/false (DOM append would print them) */
const add = (el, ...kids) => el.append(...kids.flat().filter((k) => k != null && k !== false));
async function api(path, { method = "GET", body, raw, headers = {} } = {}) {
  const opts = { method, headers: { ...headers } };
  if (method !== "GET") opts.headers["X-Piraibqp"] = "1";
  if (raw) opts.body = raw;
  else if (body !== undefined) (opts.body = JSON.stringify(body)), (opts.headers["Content-Type"] = "application/json");
  const r = await fetch(`/api/${path}`, opts);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `Something went wrong (${r.status})`);
  return data;
}
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const lower = (s) => s.charAt(0).toLowerCase() + s.slice(1);
const list = (xs) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
const when = (t) => {
  const d = new Date(t);
  const days = Math.floor((new Date().setHours(0, 0, 0, 0) - new Date(t).setHours(0, 0, 0, 0)) / 864e5);
  if (days === 0) return `Today ${d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
  if (days === 1) return "Yesterday";
  if (days < 7) return d.toLocaleDateString([], { weekday: "long" });
  return d.toLocaleDateString([], { day: "numeric", month: "short" });
};

// ---------- state (the build form is saved, so it is still there after a restart or on another visit)
const S = {
  version: "",
  subjects: null,
  views: {}, // subject slug -> what the server says about it (levels, paper types, topics)
  loadingSubject: null,
  subjectError: null,
  form: { subject: null, level: "HL", types: null, topics: [], skills: ["reading"], marks: 30, minutes: null },
  open: "subject",
  focus: null,
  q: "",
  subjectQ: "",
  settings: null,
  update: null,
  space: [],
};
let saveTimer;
function saveDraft() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => api("draft", { method: "PUT", body: S.form }).catch(() => {}), 400);
}

// keep focus and caret across re-renders
function render() {
  const a = document.activeElement;
  const keep = a && a.id ? { id: a.id, s: a.selectionStart, e: a.selectionEnd } : null;
  const route = location.hash.replace(/^#\/?/, "");
  document.getElementById("nav-build").setAttribute("aria-current", route.startsWith("library") ? "false" : "page");
  document.getElementById("nav-library").setAttribute("aria-current", route.startsWith("library") ? "page" : "false");
  let view;
  if (route.startsWith("paper/")) view = paperView(route.slice(6));
  else if (route.startsWith("library")) view = libraryView();
  else view = buildView();
  app.replaceChildren(view);
  syncViewer(route);
  if (keep) {
    const el = document.getElementById(keep.id);
    if (el) {
      el.focus();
      try {
        if (keep.s != null) el.setSelectionRange(keep.s, keep.e);
      } catch {}
    }
  }
}

// the paper beside the page, in piraibqp's own reader: the pages as images, a page count, zoom, download.
// It lives outside #app so re-rendering the page (progress, swaps) doesn't rebuild it; it is rebuilt only
// when the paper itself changes.
const reader = { key: null, zoom: 1, pages: [], base: "", v: "" };
function syncViewer(route) {
  const box = document.getElementById("viewer");
  const j = route.startsWith("paper/") ? jobs[route.slice(6)] : null;
  const f = j?.status === "done" && j.files?.[0]?.exists ? j.files[0] : null;
  document.getElementById("stage").classList.toggle("with-viewer", !!f);
  if (!f) {
    box.hidden = true;
    box.replaceChildren();
    reader.key = null;
    return;
  }
  box.hidden = false;
  const key = `${j.id}:${j.questions.map((q) => q.id).join(",")}`;
  if (reader.key === key) return;
  reader.key = key;
  reader.base = `/api/jobs/${j.id}`;
  api(`jobs/${j.id}/pages?i=0`).then((o) => {
    if (reader.key !== key) return;
    Object.assign(reader, { pages: o.pages, v: o.v });
    buildReader(box, f, j.id);
  }).catch(() => box.replaceChildren(h("p", { class: "muted small reader-note" }, "The preview could not be shown. Download the PDF instead.")));
}

function buildReader(box, f, id) {
  const count = h("span", { class: "count", "aria-live": "polite" }, `1 / ${reader.pages.length}`);
  const pct = h("span", { class: "pct" }, "Fit");
  const pages = h("div", { class: "rpages", tabindex: "0", "aria-label": `${f.name}, ${plural(reader.pages.length, "page")}` });
  const imgs = reader.pages.map((p, n) => h("img", { alt: `Page ${n + 1}`, loading: n < 2 ? "eager" : "lazy", decoding: "async", width: p.w, height: p.h }));
  pages.append(...imgs);
  const draw = () => {
    const fitW = pages.clientWidth - (pages.clientWidth < 500 ? 24 : 48);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    imgs.forEach((img, n) => {
      img.style.width = `${Math.round(fitW * reader.zoom)}px`;
      img.src = `${reader.base}/page?i=0&n=${n}&w=${Math.round(fitW * reader.zoom * dpr)}&v=${reader.v}`;
    });
    pct.textContent = reader.zoom === 1 ? "Fit" : `${Math.round(reader.zoom * 100)}%`;
  };
  const zoom = (by) => {
    const mid = (pages.scrollTop + pages.clientHeight / 2) / pages.scrollHeight;
    reader.zoom = Math.min(3, Math.max(0.5, Math.round((by ? reader.zoom + by : 1) * 4) / 4));
    draw();
    pages.scrollTop = mid * pages.scrollHeight - pages.clientHeight / 2;
  };
  pages.addEventListener("scroll", () => {
    const mid = pages.scrollTop + pages.clientHeight / 3;
    let n = 0;
    while (n + 1 < imgs.length && imgs[n + 1].offsetTop <= mid) n++;
    count.textContent = `${n + 1} / ${imgs.length}`;
  }, { passive: true });
  pages.addEventListener("keydown", (e) => {
    if (e.key === "+" || e.key === "=") zoom(0.25);
    else if (e.key === "-") zoom(-0.25);
    else if (e.key === "0") zoom(0);
  });
  box.replaceChildren(h("div", { class: "reader" },
    h("div", { class: "rbar" },
      count,
      h("span", { class: "zoom" },
        h("button", { type: "button", "aria-label": "Zoom out", onClick: () => zoom(-0.25) }, "−"),
        h("button", { type: "button", class: "pctb", "aria-label": "Fit to width", onClick: () => zoom(0) }, pct),
        h("button", { type: "button", "aria-label": "Zoom in", onClick: () => zoom(0.25) }, "+"))),
    pages));
  draw();
  let last = pages.clientWidth;
  new ResizeObserver(() => {
    if (Math.abs(pages.clientWidth - last) > 40) (last = pages.clientWidth), draw();
  }).observe(pages);
}

// ---------- build: the sentence
const view = () => S.views[S.form.subject];
const levelKey = (v) => (!v || !v.levels.length ? "HL+SL" : v.levels.length === 1 ? v.levels[0] : S.form.level === "SL" ? "SL" : "HL");
const levelName = (k) => k;
const typesFor = (v) => (v ? v.types[levelKey(v)] || [] : []);
const chosenTypes = (v) => {
  const all = typesFor(v).map((t) => t.value);
  const got = (S.form.types || all).filter((t) => all.includes(t));
  return got.length ? got : all;
};
const visibleSubs = (v, g) => g.subs.filter((s) => levelKey(v) !== "SL" || !s.hl);
const chosenTopics = (v) => {
  const ok = new Set(v.groups.flatMap((g) => visibleSubs(v, g).map((s) => s.id)));
  return S.form.topics.filter((id) => ok.has(id));
};

function topicLabel(v) {
  const ids = new Set(chosenTopics(v));
  if (!ids.size) return "every topic";
  const full = v.groups.filter((g) => visibleSubs(v, g).length && visibleSubs(v, g).every((s) => ids.has(s.id)));
  const partial = v.groups.filter((g) => !full.includes(g) && visibleSubs(v, g).some((s) => ids.has(s.id)));
  if (!partial.length && full.length === 1) return lower(full[0].name || full[0].code);
  if (!partial.length && full.every((g) => g.code)) return full.every((g) => g.code.length <= 2) ? `themes ${list(full.map((g) => g.code))}` : list(full.map((g) => g.name || g.code));
  if (ids.size === 1) return lower(v.groups.flatMap((g) => g.subs).find((s) => ids.has(s.id)).name);
  return plural(ids.size, "subtopic");
}
function typesLabel(v) {
  const all = typesFor(v);
  const got = chosenTypes(v);
  if (got.length === all.length) return "all paper types";
  if (got.length === 1) return `${all.find((t) => t.value === got[0]).label} only`;
  return `Papers ${list(got)}`;
}

function token(key, text, { placeholder = false } = {}) {
  return h("button", {
    type: "button", class: `token${placeholder ? " placeholder" : ""}`, "aria-expanded": String(S.open === key), "aria-controls": "picker",
    onClick: () => {
      S.open = S.open === key ? null : key;
      render();
    },
  }, text);
}

function buildView() {
  const v = view();
  const subj = S.subjects?.find((s) => s.slug === S.form.subject);
  const parts = ["A ", token("marks", S.form.marks), "-mark ", token("subject", subj ? subj.name : "choose a subject", { placeholder: !subj }), " paper"];
  if (v) {
    if (v.levels.length > 1) parts.push(", ", token("level", levelName(S.form.level)));
    else if (v.levels.length === 1) parts.push(`, ${v.levels[0]}`);
    if (v.acq) parts.push(", for ", token("skills", list(S.form.skills.length ? S.form.skills : ["reading"])));
    else {
      if (typesFor(v).length > 1) parts.push(", from ", token("types", typesLabel(v)));
      if (v.groups.length) parts.push(", on ", token("topics", topicLabel(v)));
      else parts.push(", on every topic");
    }
  }
  parts.push(".");
  const minutes = S.form.minutes || S.form.marks * 2;
  return h("div", {},
    h("p", { class: "sentence" }, parts),
    h("div", { class: "picker", id: "picker" }, picker(v)),
    h("div", { class: "actions" },
      h("button", { type: "button", class: "primary", disabled: !v, onClick: startBuild }, "Build paper"),
      h("span", { class: "muted", style: "font-size:14px" }, `${minutes} minutes · answer key ${S.settings?.answerKey === "none" ? "off" : "included"}`)),
    S.buildError ? h("p", { class: "error" }, S.buildError) : null);
}

function picker(v) {
  if (S.open === "marks") return marksPicker();
  if (S.open === "subject" || !S.form.subject) return subjectPicker();
  if (S.loadingSubject) return h("p", { class: "muted" }, `Reading the ${S.subjects?.find((s) => s.slug === S.loadingSubject)?.name || ""} papers and guide… the first time can take a moment.`);
  if (S.subjectError) return h("p", { class: "error" }, S.subjectError, " ", h("button", { class: "link u", onClick: () => pickSubject(S.form.subject) }, "Try again"));
  if (!v) return null;
  if (S.open === "level") return levelPicker(v);
  if (S.open === "types") return typesPicker(v);
  if (S.open === "skills") return skillsPicker();
  if (S.open === "topics") return topicsPicker(v);
  return null;
}

function marksPicker() {
  const set = (n) => {
    S.form.marks = n;
    saveDraft();
    render();
  };
  return h("div", {},
    h("label", { class: "label", for: "marks" }, "Marks"),
    h("input", { id: "marks", type: "range", min: 5, max: 150, step: 5, value: S.form.marks, onInput: (e) => set(Number(e.target.value)) }),
    h("div", { class: "pills", style: "margin-top:16px" }, [20, 30, 45, 60, 90].map((n) => h("button", { type: "button", class: "pill", "aria-pressed": String(n === S.form.marks), onClick: () => set(n) }, n))),
    h("p", { class: "muted", style: "margin-top:24px;font-size:15px" },
      h("label", { for: "minutes" }, "Time: "),
      h("input", { id: "minutes", class: "inline-num", type: "number", min: 1, max: 600, value: S.form.minutes || S.form.marks * 2,
        onChange: (e) => {
          const n = Math.round(Number(e.target.value));
          S.form.minutes = n > 0 && n !== S.form.marks * 2 ? n : null;
          saveDraft();
          render();
        } }),
      " minutes ", S.form.minutes ? h("button", { type: "button", class: "link u", onClick: () => ((S.form.minutes = null), saveDraft(), render()) }, "back to 2 per mark") : h("span", {}, "(2 per mark)")));
}

function subjectPicker() {
  if (!S.subjects) return h("p", { class: "muted" }, S.subjectsError || "Loading subjects…");
  const q = S.subjectQ.trim().toLowerCase();
  const shown = S.subjects.filter((s) => !q || s.name.toLowerCase().includes(q));
  return h("div", {},
    h("label", { class: "label", for: "subject-q" }, "Subject"),
    h("input", { id: "subject-q", class: "search", type: "search", placeholder: "Type to filter", value: S.subjectQ, autocomplete: "off",
      onInput: (e) => ((S.subjectQ = e.target.value), render()),
      onKeydown: (e) => e.key === "Enter" && shown.length === 1 && pickSubject(shown[0].slug) }),
    shown.length ? h("div", { class: "subjects" }, shown.map((s) => h("button", { type: "button", "aria-pressed": String(s.slug === S.form.subject), onClick: () => pickSubject(s.slug) }, s.name, s.acq ? h("span", { class: "tag" }, "language") : null)))
      : h("p", { class: "muted" }, "No subject matches."));
}

async function pickSubject(slug) {
  const changed = slug !== S.form.subject;
  S.form.subject = slug;
  if (changed) Object.assign(S.form, { types: null, topics: [] }), (S.focus = null);
  S.subjectError = null;
  S.subjectQ = "";
  saveDraft();
  if (!S.views[slug]) {
    S.loadingSubject = slug;
    S.open = null;
    render();
    try {
      S.views[slug] = await api(`subjects/${encodeURIComponent(slug)}`);
    } catch (e) {
      S.subjectError = e.message;
    }
    S.loadingSubject = null;
  }
  const v = S.views[slug];
  if (v) {
    if (v.levels.length === 1) S.form.level = v.levels[0];
    S.open = v.levels.length > 1 ? "level" : v.acq ? "skills" : typesFor(v).length > 1 ? "types" : v.groups.length ? "topics" : null;
  }
  render();
}

function levelPicker(v) {
  return h("div", { role: "radiogroup", "aria-label": "Level" },
    h("span", { class: "label" }, "Level"),
    h("div", { class: "pills" }, ["HL", "SL"].map((k) => h("button", {
      type: "button", class: "pill", role: "radio", "aria-checked": String(levelKey(v) === k),
      onClick: () => {
        S.form.level = k;
        saveDraft();
        S.open = typesFor(v).length > 1 ? "types" : v.groups.length ? "topics" : null;
        render();
      },
    }, levelName(k)))),
    h("p", { class: "muted small hint" }, levelKey(v) === "SL" ? "SL papers and SL content only." : "The whole course: HL and SL papers, every subtopic."));
}

function typesPicker(v) {
  const all = typesFor(v);
  const got = new Set(chosenTypes(v));
  return h("div", {},
    h("span", { class: "label" }, "Paper types"),
    h("div", { class: "rows" }, all.map((t) => h("label", { class: "row" },
      h("input", { type: "checkbox", checked: got.has(t.value),
        onChange: () => {
          const next = new Set(got);
          if (next.has(t.value)) next.delete(t.value);
          else next.add(t.value);
          if (!next.size) return render(); // one at least
          S.form.types = next.size === all.length ? null : all.map((x) => x.value).filter((x) => next.has(x));
          saveDraft();
          render();
        } }),
      h("span", { class: "name" }, t.label),
      h("span", { class: "grow muted", style: "font-size:15px" }, t.booklet ? `with ${t.booklet}` : ""),
      h("span", { class: "meta" }, `${t.years} · ${plural(t.count, "paper")}`)))),
    h("div", { class: "between", style: "margin-top:14px" },
      h("span", { class: "muted small" }, got.has(all[0]?.value) && all.length > 1 ? "Mixed like a mock exam: multiple choice is about 30% of the marks." : "Questions come only from these paper types."),
      v.groups.length ? h("button", { type: "button", class: "link", onClick: () => ((S.open = "topics"), render()) }, "Next: topics →") : null));
}

function skillsPicker() {
  const got = new Set(S.form.skills);
  const opts = [["reading", "Reading", "a text with its questions; answer on the paper"], ["writing", "Writing", "a writing paper with lined space"]];
  return h("div", {},
    h("span", { class: "label" }, "Practise"),
    h("div", { class: "rows" }, opts.map(([k, name, hint]) => h("label", { class: "row" },
      h("input", { type: "checkbox", checked: got.has(k), onChange: () => {
        const next = new Set(got);
        if (next.has(k)) next.delete(k);
        else next.add(k);
        if (!next.size) return render();
        S.form.skills = opts.map((o) => o[0]).filter((x) => next.has(x));
        saveDraft();
        render();
      } }),
      h("span", { class: "name" }, name), h("span", { class: "grow muted", style: "font-size:15px" }, hint)))),
    h("p", { class: "muted small", style: "margin-top:14px" }, "Listening papers are left out: there is no audio for them."));
}

function topicsPicker(v) {
  const ids = new Set(chosenTopics(v));
  const setIds = (list, on) => {
    const next = new Set(S.form.topics);
    for (const id of list) on ? next.add(id) : next.delete(id);
    S.form.topics = [...next];
    saveDraft();
    render();
  };
  const groups = v.groups.filter((g) => visibleSubs(v, g).length);
  if (!S.focus || !groups.some((g) => g.key === S.focus)) S.focus = (groups.find((g) => visibleSubs(v, g).some((s) => ids.has(s.id))) || groups[0])?.key;
  const fg = groups.find((g) => g.key === S.focus);
  const q = S.q.trim().toLowerCase();
  const subRow = (s) => h("label", { class: "sub" },
    h("input", { type: "checkbox", checked: ids.has(s.id), onChange: () => setIds([s.id], !ids.has(s.id)) }),
    s.code ? h("span", { class: "c" }, s.code) : null,
    h("span", { class: "n" }, s.name),
    s.hl && levelKey(v) !== "HL" ? h("span", { class: "hl", title: "HL only" }, "HL") : null);
  const matches = q ? groups.flatMap((g) => visibleSubs(v, g)).filter((s) => `${s.code} ${s.name}`.toLowerCase().includes(q)) : [];
  const used = groups.filter((g) => visibleSubs(v, g).some((s) => ids.has(s.id))).map((g) => g.code || g.name);
  return h("div", {},
    h("div", { class: "findbar" },
      h("label", { for: "topic-q", hidden: true }, "Find a subtopic"),
      h("input", { id: "topic-q", type: "search", placeholder: "Find a subtopic", value: S.q, autocomplete: "off", onInput: (e) => ((S.q = e.target.value), render()) })),
    h("div", { class: "topics" },
      q ? null : h("ul", { class: "themes", "aria-label": "Topics" }, groups.map((g) => {
        const subs = visibleSubs(v, g);
        const k = subs.filter((s) => ids.has(s.id)).length;
        const all = k === subs.length;
        return h("li", { class: `theme${g.key === S.focus ? " on" : ""}` },
          h("button", { type: "button", class: "box", "aria-label": `${all ? "Clear" : "Select all of"} ${g.name}`, onClick: () => setIds(subs.map((s) => s.id), !all) },
            h("span", { class: `tri${all ? " all" : k ? " some" : ""}` })),
          h("button", { type: "button", class: "open", "aria-pressed": String(g.key === S.focus), onClick: () => ((S.focus = g.key), render()) },
            h("span", {}, g.code ? h("span", { class: `code${g.code.length > 2 ? " long" : ""}` }, g.code) : null, h("span", { class: "t" }, g.name)),
            h("span", { class: "meta muted small" }, k === 0 ? "" : all ? "all" : `${k} of ${subs.length}`)));
      })),
      h("div", { class: "subs" },
        h("div", { class: "between", style: "margin-bottom:6px" },
          h("span", { class: "muted small" }, q ? plural(matches.length, "matching subtopic") : fg ? [fg.code ? `${fg.code} · ` : "", fg.name] : ""),
          q || !fg ? null : h("span", { style: "display:flex;gap:16px" },
            h("button", { type: "button", class: "link u", onClick: () => setIds(visibleSubs(v, fg).map((s) => s.id), true) }, "Select all"),
            h("button", { type: "button", class: "link u", onClick: () => setIds(visibleSubs(v, fg).map((s) => s.id), false) }, "Clear"))),
        h("div", { class: "rows" }, (q ? matches : fg ? visibleSubs(v, fg) : []).map(subRow)))),
    h("div", { class: "between muted small", style: "margin-top:20px" },
      h("span", {}, ids.size ? `${plural(ids.size, "subtopic")} selected, from ${used.join(", ")}${levelKey(v) === "SL" ? " · HL-only subtopics hidden" : ""}` : "Nothing selected: questions come from every topic."),
      ids.size ? h("button", { type: "button", class: "link u", onClick: () => ((S.form.topics = []), saveDraft(), render()) }, "Clear all") : null));
}

async function startBuild() {
  const v = view();
  if (!v) return;
  S.buildError = null;
  const lk = levelKey(v);
  try {
    const job = await api("jobs", { method: "POST", body: {
      subject: v.slug, level: lk === "HL+SL" ? ["HL", "SL"] : [lk], marks: S.form.marks, minutes: S.form.minutes || S.form.marks * 2,
      types: typesFor(v).length > 1 && chosenTypes(v).length < typesFor(v).length ? chosenTypes(v) : null,
      topics: v.acq ? [] : chosenTopics(v), skills: v.acq ? S.form.skills : [],
    } });
    location.hash = `#/paper/${job.id}`;
  } catch (e) {
    S.buildError = e.message;
    render();
  }
}

// ---------- the paper: progress, then download and swap
const jobs = {}; // id -> latest job state
let stream = null;
function watch(id) {
  if (stream?.id === id) return;
  stream?.es.close();
  const es = new EventSource(`/api/jobs/${id}/events`);
  stream = { id, es };
  es.onmessage = (e) => {
    jobs[id] = JSON.parse(e.data);
    if (location.hash === `#/paper/${id}`) render();
    if (!["running", "queued"].includes(jobs[id].status)) es.close(), (stream = null);
  };
  es.onerror = () => {
    es.close();
    stream = null;
    reconnect(id);
  };
}
// the server went away (stopped, restarted): keep asking until it answers, then show where the build is
function reconnect(id, tries = 0) {
  if (location.hash !== `#/paper/${id}`) return;
  api(`jobs/${id}`).then((j) => {
    S.offline = false;
    jobs[id] = j;
    render();
    if (["running", "queued"].includes(j.status)) watch(id);
  }).catch(() => {
    if (tries === 1) (S.offline = true), render();
    setTimeout(() => reconnect(id, tries + 1), Math.min(10000, 1500 * (tries + 1)));
  });
}

function paperView(id) {
  const j = jobs[id];
  if (!j) {
    api(`jobs/${id}`).then((x) => ((jobs[id] = x), render())).catch((e) => ((jobs[id] = { id, status: "missing", error: e.message }), render()));
    return h("p", { class: "muted" }, "Loading…");
  }
  if (j.status === "missing") return h("div", {}, h("p", { class: "error" }, j.error), h("a", { href: "#/" }, "Build a paper"));
  if (j.status === "running" || j.status === "queued") watch(id);
  const busy = j.status === "running" || j.status === "queued";
  const files = j.files || [];
  const out = h("div", {},
    h("a", { href: "#/", class: "back", onClick: () => loadRequest(j.request) }, "← Change"),
    h("div", { class: "bar", role: "progressbar", "aria-label": "Build progress", "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": Math.round((j.progress || 0) * 100) },
      h("span", { style: `width:${Math.round((j.progress || (busy ? 0.02 : 0)) * 100)}%` })),
    h("div", { class: "status", "aria-live": "polite" }, S.offline ? "piraibqp is not answering. Start it again: this build will be here." : j.status === "done" ? `Ready · ${when(j.created)}` : j.stage || "Starting…"));
  if (j.status === "failed" || j.status === "interrupted") {
    add(out,
      h("h1", {}, j.status === "failed" ? "That didn't work" : "This build was stopped"),
      h("p", { class: j.status === "failed" ? "error" : "muted" }, j.error || "piraibqp was closed while it was building. It can carry on: papers already downloaded are kept."),
      h("div", { class: "actions" },
        h("button", { type: "button", class: "primary", onClick: () => api(`jobs/${id}/resume`, { method: "POST" }).then((x) => ((jobs[id] = x), watch(id), render())) }, j.status === "failed" ? "Try again" : "Resume"),
        h("a", { href: "#/", class: "secondary", onClick: () => loadRequest(j.request) }, "Change the paper")));
    return out;
  }
  if (busy) {
    add(out, h("h1", {}, "Building your paper"), h("p", { class: "muted" }, "Papers already on this computer are used first. Going back cancels this build, and nothing of it is kept."));
    return out;
  }
  const qn = j.questions.length;
  add(out,
    h("h1", {}, j.title),
    h("p", { class: "lede" }, `${j.marks} marks · ${j.minutes || j.request?.minutes} minutes · ${plural(qn, "question")}`),
    h("div", { class: "actions tight" },
      files[0]?.exists ? h("a", { class: "primary", href: `/api/jobs/${id}/file?i=0`, download: files[0].name }, "Download PDF") : h("span", { class: "error" }, "The PDF is no longer in its folder."),
      files[0]?.exists ? h("a", { class: "secondary", href: `/api/jobs/${id}/file?i=0&inline=1`, target: "_blank", rel: "noopener" }, "Open") : null,
      files[1]?.exists ? h("a", { class: "secondary", href: `/api/jobs/${id}/file?i=1`, download: files[1].name }, "Answer key") : null,
      h("a", { class: "secondary", href: "#/", onClick: () => loadRequest(j.request) }, "Build another")),
    files[0] ? h("p", { class: "muted small saved" }, `Saved as ${files[0].name} in ${S.settings?.outDir || "your papers folder"}`) : null,
    j.warnings?.length ? h("ul", { class: "notes" }, j.warnings.map((w) => h("li", {}, w))) : null,
    h("div", { class: "between muted small listhead" }, h("span", {}, "Questions"), h("span", {}, "Swap any you've seen before")),
    h("ol", { class: "qlist" }, j.questions.map((q) => h("li", {},
      h("span", { class: "n" }, q.num),
      h("span", { class: "s" }, q.sub || (q.mcq ? "Multiple choice" : "Question"), h("br"), h("span", { class: "r" }, q.ref)),
      h("span", { class: "m" }, plural(q.marks, "mark")),
      h("button", { type: "button", "aria-label": `Swap question ${q.num}`, disabled: S.swapping, onClick: () => swap(id, q.num) }, S.swapping === q.num ? "…" : "Swap")))),
    S.swapError ? h("p", { class: "error small" }, S.swapError) : null,
    h("p", { class: "muted small after" }, "The answer key and the sources are at the end of the PDF."));
  return out;
}

async function swap(id, num) {
  S.swapping = num;
  S.swapError = null;
  render();
  try {
    jobs[id] = await api(`jobs/${id}/swap`, { method: "POST", body: { num } });
  } catch (e) {
    S.swapError = `Question ${num}: ${e.message}`;
  }
  S.swapping = null;
  render();
}

function loadRequest(r) {
  if (!r) return;
  Object.assign(S.form, {
    subject: r.subject, level: r.level?.includes("HL") || !r.level?.length ? "HL" : "SL", types: r.types, topics: r.topics || [],
    skills: r.skills?.length ? r.skills : ["reading"], marks: r.marks, minutes: r.minutes !== r.marks * 2 ? r.minutes : null,
  });
  S.open = null;
  saveDraft();
  if (!S.views[r.subject]) pickSubject(r.subject).then(() => ((S.open = null), render()));
}

// ---------- library: papers, writing space, settings
let libraryJobs = null;
function libraryView() {
  if (!libraryJobs) api("jobs").then((x) => ((libraryJobs = x), render())).catch(() => ((libraryJobs = []), render()));
  const st = S.settings;
  const rows = (libraryJobs || []).filter((j) => j.status !== "queued" || j.title);
  return h("div", {},
    h("section", {},
      h("h1", { style: "margin-top:0" }, "Library"),
      !libraryJobs ? h("p", { class: "muted" }, "Loading…") : !rows.length ? h("p", { class: "muted" }, "Papers you build appear here.") :
        h("div", { style: "overflow-x:auto" }, h("table", { class: "t" },
          h("thead", {}, h("tr", {}, h("th", { scope: "col", style: "width:58%" }, "Paper"), h("th", { scope: "col", style: "width:12%" }, "Marks"), h("th", { scope: "col", style: "width:18%" }, "Made"), h("th", { scope: "col", style: "width:12%" }, h("span", { hidden: true }, "Actions")))),
          h("tbody", {}, rows.map((j) => h("tr", {},
            h("th", { scope: "row" }, h("a", { href: `#/paper/${j.id}` }, j.title || "Paper"), j.status !== "done" ? h("span", { class: "muted small" }, ` · ${j.status === "running" || j.status === "queued" ? "building" : j.status === "interrupted" ? "stopped" : "failed"}`) : null),
            h("td", { class: "num" }, j.marks || j.request?.marks),
            h("td", { class: "muted nowrap" }, when(j.created)),
            h("td", { class: "right" }, h("a", { href: "#/", class: "muted small", onClick: () => loadRequest(j.request) }, "Again")))))))),
    h("section", {},
      h("h2", {}, "Writing space"),
      h("p", { class: "muted", style: "margin:0 0 16px;font-size:14px" }, "Add dotted answer lines to any numbered PDF: 2 lines per mark after each question."),
      h("label", { class: "drop", onDragover: (e) => (e.preventDefault(), e.currentTarget.classList.add("over")), onDragleave: (e) => e.currentTarget.classList.remove("over"),
        onDrop: (e) => (e.preventDefault(), e.currentTarget.classList.remove("over"), upload(e.dataTransfer.files)) },
        "Drop PDFs here, or ", h("span", { style: "text-decoration:underline" }, "choose files"),
        h("input", { type: "file", accept: "application/pdf,.pdf", multiple: true, "aria-label": "Choose PDFs", onChange: (e) => upload(e.target.files) })),
      S.space.length ? h("div", { class: "rows", style: "margin-top:14px" }, S.space.map((x) => h("div", { class: "row", style: "cursor:default" },
        h("span", { class: "grow" }, x.name), h("span", { class: "meta" }, x.error ? h("span", { class: "error" }, x.error) : x.busy ? "Adding lines…" : `${plural(x.questions, "question")}`),
        x.id ? h("a", { href: `/api/space/${x.id}`, download: x.name }, "Download") : null))) : null),
    h("section", {},
      h("h2", {}, "Settings"),
      !st ? null : h("div", { class: "rows", style: "margin-top:8px" },
        cycle("Writing space", !st.writingSpace ? "off" : st.spacePer, [["part", "After each part"], ["question", "After each question"], ["off", "Off"]], (v) => ({ space: v })),
        cycle("Repeat check", st.avoidRepeats, [[true, "On"], [false, "Off"]], (v) => ({ avoidRepeats: v }), st.avoidRepeats ? "Avoids questions from your last 14 days · " : "Questions may repeat · "),
        cycle("Answer key", st.answerKey, [["appended", "At the end"], ["separate", "Separate PDF"], ["none", "Off"]], (v) => ({ answerKey: v })),
        cycle("Keep downloaded papers", st.cacheLimitMB, st.cacheLimits.map((mb) => [mb, mb >= 1000 ? `${mb / 1000} GB` : `${mb} MB`]), (v) => ({ cacheLimitMB: v }), `${st.cacheMB} MB used · `),
        folderSetting(st)),
      h("p", { class: "muted small", style: "margin-top:12px" }, "Click a setting to change it."),
      h("div", { class: "between", style: "margin-top:28px" },
        h("span", { style: "display:flex;gap:24px;flex-wrap:wrap" },
          h("button", { type: "button", class: "link", onClick: checkUpdate }, S.update?.version ? `Update to ${S.update.version}` : "Check for updates"),
          h("button", { type: "button", class: "link", onClick: clearCache }, "Clear cache")),
        h("button", { type: "button", class: "link danger", onClick: stopServer }, "Stop piraibqp")),
      S.note ? h("p", { class: "muted small", "aria-live": "polite" }, S.note) : null));
}

function cycle(label, value, options, patch, prefix = "") {
  const i = Math.max(0, options.findIndex(([v]) => v === value));
  return h("button", { type: "button", class: "setting", onClick: async () => {
    const [next] = options[(i + 1) % options.length];
    S.settings = await api("settings", { method: "PUT", body: patch(next) });
    render();
  } }, h("span", {}, label), h("span", { class: "v" }, prefix, options[i][1]));
}

let editingFolder = false;
function folderSetting(st) {
  if (!editingFolder) return h("button", { type: "button", class: "setting", onClick: () => ((editingFolder = true), render(), document.getElementById("folder")?.select()) }, h("span", {}, "Save papers to"), h("span", { class: "v" }, st.outDir));
  const done = async (e) => {
    editingFolder = false;
    const val = e.target.value.trim();
    if (val && val !== st.outDir) S.settings = await api("settings", { method: "PUT", body: { outDir: val } });
    render();
  };
  return h("div", { class: "setting" }, h("label", { for: "folder" }, "Save papers to"),
    h("input", { id: "folder", value: st.outDir, onBlur: done, onKeydown: (e) => (e.key === "Enter" ? e.target.blur() : e.key === "Escape" ? ((editingFolder = false), render()) : null) }));
}

async function upload(fileList) {
  for (const f of [...fileList]) {
    const item = { name: f.name, busy: true };
    S.space.unshift(item);
    render();
    try {
      if (!/\.pdf$/i.test(f.name) && f.type !== "application/pdf") throw new Error("Not a PDF");
      Object.assign(item, await api("space", { method: "POST", raw: f, headers: { "Content-Type": "application/pdf", "X-File-Name": encodeURIComponent(f.name) } }), { busy: false });
    } catch (e) {
      Object.assign(item, { busy: false, error: e.message });
    }
    render();
  }
}

async function checkUpdate() {
  try {
    if (S.update?.version) {
      S.note = "Updating…";
      render();
      S.note = (await api("update", { method: "POST" })).message;
    } else {
      const r = await api("update");
      S.update = r.update;
      S.note = r.update ? `piraibqp ${r.update.version} is available.${r.canSelfUpdate ? "" : ` ${r.hint}`}` : `piraibqp ${r.version} is the newest version.`;
    }
  } catch (e) {
    S.note = e.message;
  }
  render();
}

async function clearCache() {
  if (!confirm("Delete downloaded papers, extracted questions and topic lists? They are downloaded again when needed.")) return;
  S.settings = await api("cache/clear", { method: "POST" });
  S.views = {};
  S.note = "Cache cleared.";
  render();
}

async function stopServer() {
  if (!confirm("Stop piraibqp? Builds that are running carry on the next time you start it.")) return;
  await api("stop", { method: "POST" }).catch(() => {});
  document.body.replaceChildren(h("main", {}, h("h1", {}, "piraibqp is stopped"), h("p", { class: "muted" }, "Start piraibqp again to come back. Your papers and settings are kept.")));
}

// ---------- start
// going back from a paper that is still being built cancels it (the server keeps nothing of it)
let lastRoute = location.hash;
function cancelBuild(id) {
  const j = jobs[id];
  if (!j || !["running", "queued"].includes(j.status)) return;
  if (stream?.id === id) stream.es.close(), (stream = null);
  delete jobs[id];
  libraryJobs = null;
  api(`jobs/${id}/cancel`, { method: "POST" }).catch(() => {});
}
window.addEventListener("hashchange", () => {
  const from = lastRoute.match(/^#\/paper\/(\w+)/);
  lastRoute = location.hash;
  if (from && /^#?\/?$/.test(location.hash)) cancelBuild(from[1]);
  if (location.hash.startsWith("#/library")) libraryJobs = null;
  S.swapError = null;
  render();
  app.focus({ preventScroll: true });
});

(async () => {
  try {
    const st = await api("state");
    S.version = st.version;
    S.settings = st.settings;
    S.update = st.update;
    document.getElementById("version").textContent = `v${st.version}`;
    if (st.draft && typeof st.draft === "object") Object.assign(S.form, st.draft);
    if (S.form.level !== "SL") S.form.level = "HL"; // "HL+SL" was a choice before 0.8: HL now covers it
  } catch {}
  render();
  try {
    S.subjects = await api("subjects");
  } catch (e) {
    S.subjectsError = `Could not load subjects: ${e.message}`;
  }
  if (S.form.subject && S.subjects?.some((s) => s.slug === S.form.subject)) {
    await pickSubject(S.form.subject);
    S.open = null;
  } else S.form.subject = null;
  render();
})();

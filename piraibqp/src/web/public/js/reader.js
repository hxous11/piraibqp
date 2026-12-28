// piraibqp's own PDF reader: the pages as pictures, page count, zoom, and going to a question or its answer.
import { api } from "./api.js";
import { button, fill, h, plural } from "./dom.js";

const HEAD = 12; // points kept above a question when going to it

/** el: put it on the page. show(job): (re)load a paper. goTo(num): its question, or its answer in the answer key. */
export function createReader() {
  const count = h("span", { class: "count muted", "aria-live": "polite" });
  const pct = button("rbtn wide", "Fit", () => zoom(0), { "aria-label": "Fit to width" });
  const pages = h("div", { class: "rpages", tabindex: "0", role: "region", "aria-label": "Pages" });
  const tabs = h("div", { class: "segments", role: "group", "aria-label": "Show" });
  const tabQ = button("", "Questions", () => showTab("q"));
  const tabA = button("", "Answer key", () => showTab("a"));
  tabs.append(tabQ, tabA);
  const el = h("section", { class: "reader", "aria-label": "Paper preview" },
    h("div", { class: "rbar" }, tabs, count, h("span", { class: "zoom" }, button("rbtn", "−", () => zoom(-0.25), { "aria-label": "Zoom out" }), pct, button("rbtn", "+", () => zoom(0.25), { "aria-label": "Zoom in" }))),
    pages);

  let job = null;
  let docs = {}; // file index -> {pages, v}
  let file = 0;
  let tab = "q";
  let size = 1;
  let sheets = []; // [{box, img, w, h}]
  let marked = null;
  let width = 0;

  const keyStart = () => job?.where?.key || null;
  const setTab = (t) => {
    tab = t;
    tabQ.setAttribute("aria-pressed", String(t === "q"));
    tabA.setAttribute("aria-pressed", String(t === "a"));
  };

  function draw() {
    if (!sheets.length || !pages.clientWidth) return;
    width = pages.clientWidth;
    const fit = width - (width < 500 ? 24 : 64);
    const px = Math.round(fit * size);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    sheets.forEach((s, n) => {
      s.box.style.width = `${px}px`;
      s.img.src = `/api/jobs/${job.id}/page?i=${file}&n=${n}&w=${Math.round(px * dpr)}&v=${docs[file].v}`;
    });
    pct.textContent = size === 1 ? "Fit" : `${Math.round(size * 100)}%`;
  }

  function zoom(by) {
    const mid = (pages.scrollTop + pages.clientHeight / 2) / pages.scrollHeight;
    size = Math.min(3, Math.max(0.5, Math.round((by ? size + by : 1) * 4) / 4));
    draw();
    pages.scrollTop = mid * pages.scrollHeight - pages.clientHeight / 2;
  }

  async function load(i) {
    const j = job;
    docs[i] ||= await api(`jobs/${j.id}/pages?i=${i}`);
    if (job !== j) return;
    file = i;
    marked = null;
    sheets = docs[i].pages.map((p, n) => {
      const img = h("img", { alt: `Page ${n + 1}`, loading: n < 2 ? "eager" : "lazy", decoding: "async", width: p.w, height: p.h });
      return { ...p, img, box: h("div", { class: "sheet" }, img) };
    });
    fill(pages, sheets.map((s) => s.box));
    pages.setAttribute("aria-label", `${j.files[i].name}, ${plural(sheets.length, "page")}`);
    draw();
    pages.scrollTop = 0;
    onScroll();
  }

  const scrollTo = (p, y) => {
    const s = sheets[p];
    if (s) pages.scrollTop = s.box.offsetTop + (Math.max(0, y - HEAD) / s.h) * s.box.offsetHeight;
  };

  async function showTab(t) {
    const key = keyStart();
    if (t === "a" && !key) return;
    const want = t === "a" ? key.file : 0;
    try {
      if (want !== file || !sheets.length) await load(want);
      scrollTo(t === "a" ? key.p : 0, 0);
      setTab(t);
    } catch (e) {
      fill(pages, h("p", { class: "muted" }, e.message));
    }
  }

  function mark(at) {
    marked?.remove();
    marked = null;
    const s = sheets[at.p];
    if (!s || at.y2 == null) return;
    const end = at.p2 === at.p ? at.y2 : s.h - 30;
    marked = h("div", { class: "marked" });
    marked.style.top = `${((at.y - 5) / s.h) * 100}%`;
    marked.style.height = `${((end - at.y + 8) / s.h) * 100}%`;
    s.box.append(marked);
  }

  function onScroll() {
    if (!sheets.length) return;
    const mid = pages.scrollTop + pages.clientHeight / 3;
    let n = 0;
    while (n + 1 < sheets.length && sheets[n + 1].box.offsetTop <= mid) n++;
    count.textContent = `Page ${n + 1} of ${sheets.length}`;
    const key = keyStart();
    if (key) setTab(key.file === file && n >= key.p ? "a" : "q");
  }
  pages.addEventListener("scroll", onScroll, { passive: true });
  pages.addEventListener("keydown", (e) => {
    if (e.key === "+" || e.key === "=") zoom(0.25);
    else if (e.key === "-") zoom(-0.25);
    else if (e.key === "0") zoom(0);
  });
  const watch = new ResizeObserver(() => Math.abs(pages.clientWidth - width) > 40 && draw());
  watch.observe(pages);

  return {
    el,
    close: () => watch.disconnect(),
    /** Whether goTo() works (papers built before 0.8.3 do not say where their questions are). */
    knows: (num) => !!job?.where?.q?.[num],
    async show(j) {
      job = j;
      docs = {};
      sheets = [];
      tabs.hidden = !keyStart();
      setTab("q");
      if (!j.files[0]?.exists) return fill(pages, h("p", { class: "muted" }, "The PDF is no longer in its folder."));
      try {
        await load(0);
      } catch (e) {
        fill(pages, h("p", { class: "muted" }, `The preview could not be shown: ${e.message}`));
      }
    },
    async goTo(num) {
      const at = tab === "a" ? job.where?.a?.[num] : job.where?.q?.[num];
      if (!at) return;
      if (tab === "q") mark(at);
      scrollTo(at.p, at.y);
      if (el.getBoundingClientRect().top > window.innerHeight / 2) el.scrollIntoView(); // below the list on a phone
    },
  };
}

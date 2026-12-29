// New paper, first step: which subject.
import { api } from "../api.js";
import { button, fill, h } from "../dom.js";
import { formOf, S } from "../state.js";

const GROUPS = [
  ["Sciences", /^(Biology|Chemistry|Physics|Computer Science|Design Technology|Environmental|Sports|Astronomy|Marine|Nature of Science|Food)/i],
  ["Maths", /^(Math|Further Math)/i],
  ["Individuals and societies", /^(Business|Economics|Geography|Global Politics|History|Philosophy|Psychology|Social|ITGS|Information Tech|Digital|World|Peace|Political|Human Rights|Classical Greek and Roman|Brazilian|Turkey|Chile|Historia)/i],
  ["Arts and English", /^(English|Music|Visual|Dance|Film|Theatre|Literature|Text and)/i],
];
const groupOf = (s) => (s.acq ? "Languages" : GROUPS.find(([, re]) => re.test(s.name))?.[0] || "Other subjects");
const ORDER = [...GROUPS.map(([g]) => g), "Other subjects", "Languages"];
const link = (s, cls, ...kids) => h("a", { class: cls, href: `#/new/${encodeURIComponent(s.slug)}` }, kids.length ? kids : s.name);

export function mount(root) {
  const find = h("input", { id: "find", type: "search", placeholder: "Find a subject", "aria-label": "Find a subject", autocomplete: "off" });
  const body = h("div", {}, h("p", { class: "muted" }, "Loading subjects…"));
  root.append(h("div", { class: "page" }, h("div", { class: "page-head" }, h("h1", {}, "Which subject?"), find), body));
  let gone = false;

  function draw() {
    const q = find.value.trim().toLowerCase();
    const shown = S.subjects.filter((s) => s.name.toLowerCase().includes(q));
    const recent = q ? [] : S.draft.recent.map((slug) => S.subjects.find((s) => s.slug === slug)).filter(Boolean);
    if (!shown.length) return fill(body, h("p", { class: "muted" }, "No subject matches."));
    fill(body,
      recent.length ? h("section", { class: "block" }, h("h2", { class: "label" }, "Used recently"), h("div", { class: "cards" }, recent.map((s) => {
        const f = formOf(s.slug);
        const n = f.topics.length;
        return link(s, "card", h("span", { class: "card-name" }, s.name), h("span", { class: "muted small" }, s.acq ? f.skills.join(" and ") : `${f.level}, ${n ? `${n} topic${n === 1 ? "" : "s"} chosen` : "every topic"}`));
      }))) : null,
      h("div", { class: "subject-groups" }, ORDER.map((g) => [g, shown.filter((s) => groupOf(s) === g)]).filter(([, l]) => l.length).map(([g, l]) =>
        h("section", {}, h("h2", { class: "label" }, g), h("ul", { class: "subjects" }, l.map((s) => h("li", {}, link(s, ""))))))));
  }
  find.addEventListener("input", () => S.subjects && draw());
  find.addEventListener("keydown", (e) => {
    const first = body.querySelector(".subjects a");
    if (e.key === "Enter" && find.value.trim() && first) location.hash = first.getAttribute("href");
  });
  async function load() {
    try {
      S.subjects ||= await api("subjects");
      if (!gone) draw();
    } catch (e) {
      if (!gone) fill(body, h("p", { class: "error after" }, e.message), button("btn", "Try again", () => (fill(body, h("p", { class: "muted" }, "Loading subjects…")), load())));
    }
  }
  load();
  return () => (gone = true);
}

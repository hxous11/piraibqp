// Writing space: answer lines for any numbered PDF.
import { api } from "../api.js";
import { choices, fill, h, plural } from "../dom.js";
import { S } from "../state.js";

const done = []; // files of this visit, newest first
let per = null;

export function mount(root) {
  per ||= S.settings.spacePer;
  const rows = h("ul", { class: "papers" });
  const pick = choices("Add lines after", [["part", "Each part"], ["question", "Each question"]], per, (v) => pick.set((per = v)));
  const draw = () => fill(rows, done.map((x) => h("li", {},
    h("div", { class: "about" }, h("span", { class: "name" }, x.name), h("span", { class: x.error ? "error small" : "muted small" }, x.error || (x.busy ? "Adding lines…" : `Lines added to ${plural(x.questions, "question")}`))),
    x.id ? h("a", { class: "btn", href: `/api/space/${x.id}`, download: x.name }, "Download") : null)));
  async function upload(files) {
    for (const f of [...files]) {
      const item = { name: f.name, busy: true };
      done.unshift(item);
      draw();
      try {
        if (!/\.pdf$/i.test(f.name) && f.type !== "application/pdf") throw new Error("Not a PDF");
        Object.assign(item, await api("space", { method: "POST", raw: f, headers: { "Content-Type": "application/pdf", "X-File-Name": encodeURIComponent(f.name), "X-Space-Per": per } }), { busy: false });
      } catch (e) {
        Object.assign(item, { busy: false, error: e.message });
      }
      draw();
    }
  }
  const drop = h("label", { class: "drop",
    onDragover: (e) => (e.preventDefault(), drop.classList.add("over")), onDragleave: () => drop.classList.remove("over"),
    onDrop: (e) => (e.preventDefault(), drop.classList.remove("over"), upload(e.dataTransfer.files)) },
    h("span", {}, "Drop PDFs here"), h("span", { class: "btn", "aria-hidden": "true" }, "Choose files"),
    h("input", { type: "file", accept: "application/pdf,.pdf", multiple: true, "aria-label": "Choose PDFs", onChange: (e) => (upload(e.target.files), (e.target.value = "")) }));
  root.append(h("div", { class: "page narrow" },
    h("h1", {}, "Add writing space to a PDF"),
    h("p", { class: "muted" }, "Works on any PDF with numbered questions: two lines for each mark. Your original file is not changed."),
    h("div", { class: "inline" }, h("span", {}, "Add lines after"), pick), drop, rows,
    h("p", { class: "muted small" }, `Copies are saved in ${S.settings.outDir}/Writing space.`)));
  draw();
}

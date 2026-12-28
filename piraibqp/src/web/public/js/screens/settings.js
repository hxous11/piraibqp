// Settings: every choice is visible, and saved as soon as it is made.
import { api } from "../api.js";
import { ask, button, choices, fill, h, toast } from "../dom.js";
import { S } from "../state.js";

export function mount(root) {
  const page = h("div", { class: "page narrow settings" });
  root.append(page);
  const save = async (patch) => {
    try {
      S.settings = await api("settings", { method: "PUT", body: patch });
    } catch (e) {
      toast(e.message);
    }
  };
  const row = (name, about, ...control) => h("div", { class: "setting" }, h("div", {}, h("span", { class: "name" }, name), about instanceof Node ? about : h("span", { class: "muted small" }, about)), h("div", { class: "control" }, control));
  const choose = (name, about, items, value, patch) => {
    const c = choices(name, items, value, async (v) => (c.set(v), await save(patch(v))));
    return row(name, about, c);
  };
  const part = (title, ...rows) => h("section", { class: "block" }, h("h2", { class: "label" }, title), rows);

  const st = S.settings;
  const onOff = [[true, "On"], [false, "Off"]];

  // where papers are saved
  const folder = h("span", { class: "muted small wrap" }, st.outDir);
  const input = h("input", { class: "text", id: "folder", "aria-label": "Folder", value: st.outDir, hidden: true });
  const edit = button("btn", "Change folder", async () => {
    if (input.hidden) {
      input.hidden = false;
      folder.hidden = true;
      edit.textContent = "Save";
      input.focus();
      input.select();
      return;
    }
    if (input.value.trim()) await save({ outDir: input.value.trim() });
    input.value = folder.textContent = S.settings.outDir;
    input.hidden = true;
    folder.hidden = false;
    edit.textContent = "Change folder";
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") edit.click();
    if (e.key === "Escape") (input.value = S.settings.outDir), edit.click();
  });

  const usedMB = h("span", { class: "muted small" }, `${st.cacheMB} MB used`);
  const cache = choices("Keep downloaded papers", st.cacheLimits.map((mb) => [mb, mb >= 1000 ? `${mb / 1000} GB` : `${mb} MB`]), st.cacheLimitMB, async (v) => (cache.set(v), await save({ cacheLimitMB: v }), (usedMB.textContent = `${S.settings.cacheMB} MB used`)));
  const clear = button("link", "Clear", async () => {
    if (!(await ask("Clear downloaded papers?", "Downloaded papers, question counts and topic lists are deleted, and downloaded again when needed. Papers you built stay, but their questions can no longer be swapped.", "Clear"))) return;
    try {
      S.settings = await api("cache/clear", { method: "POST" });
      S.subjects = null;
      usedMB.textContent = `${S.settings.cacheMB} MB used`;
      toast("Cleared.");
    } catch (e) {
      toast(e.message);
    }
  });

  // updates
  const news = h("span", { class: "muted small", role: "status" }, S.update ? `Version ${S.update.version} is available` : "");
  const update = button("btn", S.update ? "Update" : "Check for updates", async () => {
    update.disabled = true;
    news.textContent = S.update ? "Updating…" : "Checking…";
    try {
      if (S.update) news.textContent = (await api("update", { method: "POST" })).message;
      else {
        const r = await api("update");
        S.update = r.update;
        news.textContent = r.update ? `Version ${r.update.version} is available.${r.canSelfUpdate ? "" : ` ${r.hint}`}` : "Up to date";
        if (r.update) update.textContent = "Update";
      }
    } catch (e) {
      news.textContent = e.message;
    }
    update.disabled = false;
  });
  const stop = button("btn", "Stop", async () => {
    if (!(await ask("Stop piraibqp?", "A paper that is being built can be resumed the next time you start it.", "Stop"))) return;
    await api("stop", { method: "POST" }).catch(() => {});
    document.body.replaceChildren(h("main", {}, h("div", { class: "page narrow" }, h("h1", {}, "piraibqp is stopped"), h("p", { class: "muted" }, "Start piraibqp again to come back. Your papers and settings are kept."))));
  });

  fill(page, h("h1", {}, "Settings"),
    part("Every new paper",
      choose("Answer key", "Where the answers go", [["appended", "At the end"], ["separate", "Separate PDF"], ["none", "None"]], st.answerKey, (v) => ({ answerKey: v })),
      choose("Lines to write on", "Two lines for each mark, after", [["part", "Each part"], ["question", "Each question"], ["off", "None"]], st.writingSpace ? st.spacePer : "off", (v) => ({ space: v })),
      choose("Avoid repeats", "Skip questions from your last 14 days", onOff, st.avoidRepeats, (v) => ({ avoidRepeats: v }))),
    part("On this computer",
      row("Save papers to", h("div", {}, folder, input), edit),
      choose("Count questions in the background", "Reads a subject's papers while you choose, to show the marks on each topic", onOff, st.readAhead, (v) => ({ readAhead: v })),
      row("Keep downloaded papers", usedMB, cache, clear)),
    part("The app",
      row(`Version ${S.version}`, news, update),
      row("Stop piraibqp", "Your papers and settings stay", stop)));
}

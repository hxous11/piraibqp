// piraibqp in the browser. No framework: every screen is one file in js/screens with a mount(root, ...params)
// that builds it once and then changes only what changed; it may return a function to call when it is left.
// Text from the site is always set as text, never as HTML.
import { api } from "./js/api.js";
import { h } from "./js/dom.js";
import { loadDraft, S } from "./js/state.js";
import { askEmail } from "./js/email.js";
import { cancelIfBusy } from "./js/jobs.js";
import * as paper from "./js/screens/paper.js";
import * as papers from "./js/screens/papers.js";
import * as settings from "./js/screens/settings.js";
import * as setup from "./js/screens/setup.js";
import * as space from "./js/screens/space.js";
import * as subjects from "./js/screens/subjects.js";

const app = document.getElementById("app");
// address -> [screen, part of the top bar, page title]
const ROUTES = [
  [/^$/, subjects, "new", "New paper"],
  [/^new\/([^/]+)$/, setup, "new", "New paper"],
  [/^paper\/(\w+)$/, paper, "papers", "Paper"],
  [/^(?:papers|library)$/, papers, "papers", "My papers"],
  [/^space$/, space, "space", "Writing space"],
  [/^settings$/, settings, "settings", "Settings"],
];

let leave = null;
let last = null;
function go() {
  const at = location.hash.replace(/^#\/?/, "");
  const from = last?.match(/^paper\/(\w+)/);
  const [re, screen, nav, title] = ROUTES.find(([r]) => r.test(at)) || ROUTES[0];
  // going back to New paper from a paper that is still being built cancels it (the server keeps nothing of it)
  if (from && nav === "new") cancelIfBusy(from[1]);
  leave?.();
  for (const a of document.querySelectorAll("[data-nav]")) a.toggleAttribute("aria-current", false), a.dataset.nav === nav && a.setAttribute("aria-current", "page");
  document.title = `${title} · piraibqp`;
  const root = h("div", { class: "screen" });
  app.replaceChildren(root);
  leave = screen.mount(root, ...(at.match(re)?.slice(1).map(decodeURIComponent) || [])) || null;
  if (last !== null) {
    app.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
  last = at;
}
window.addEventListener("hashchange", go);

(async () => {
  try {
    const st = await api("state");
    Object.assign(S, { version: st.version, settings: st.settings, update: st.update });
    loadDraft(st.draft);
    if (st.needsEmail) await askEmail();
  } catch (e) {
    app.replaceChildren(h("p", { class: "page error" }, e.message));
    return;
  }
  go();
})();

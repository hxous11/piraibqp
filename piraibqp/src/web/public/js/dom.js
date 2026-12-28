// Building the page, and small texts.
export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === "class") el.className = v;
    else if (k in el && typeof v !== "string") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  add(el, ...kids);
  return el;
}
/** append, skipping null/false (DOM append would print them) */
export const add = (el, ...kids) => (el.append(...kids.flat(2).filter((k) => k != null && k !== false)), el);
export const fill = (el, ...kids) => (el.replaceChildren(), add(el, ...kids));
export const button = (cls, text, onClick, props = {}) => h("button", { type: "button", class: cls, onClick, ...props }, text);

/** A row of choices, one of them on: items [[value, label]]; onPick(value). .set(value) changes it. */
export function choices(label, items, value, onPick) {
  const el = h("div", { class: "choices", role: "group", "aria-label": label },
    items.map(([v, text]) => button("choice", text, () => onPick(v), { "aria-pressed": String(v === value) })));
  el.set = (v) => [...el.children].forEach((b, i) => b.setAttribute("aria-pressed", String(items[i][0] === v)));
  return el;
}

export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const list = (xs) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
export const when = (t) => {
  const d = new Date(t);
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(t).setHours(0, 0, 0, 0)) / 864e5);
  if (days === 0) return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (days === 1) return "Yesterday";
  return d.toLocaleDateString([], { day: "numeric", month: "short", ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }) });
};

let toastTimer;
/** A short message at the bottom of the window. */
export function toast(text) {
  const el = document.getElementById("toast");
  el.textContent = text;
  el.classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("on"), 6000);
}

/** Ask before something that cannot be undone. Resolves to true or false. */
export function ask(title, text, yes) {
  return new Promise((resolve) => {
    const d = h("dialog", { class: "ask", "aria-labelledby": "ask-title" },
      h("h2", { id: "ask-title" }, title), h("p", { class: "muted" }, text),
      h("form", { method: "dialog", class: "row-actions" }, h("button", { class: "btn", value: "no", autofocus: true }, "Keep"), h("button", { class: "btn primary", value: "yes" }, yes)));
    d.addEventListener("close", () => (d.remove(), resolve(d.returnValue === "yes")));
    document.body.append(d);
    d.showModal();
  });
}

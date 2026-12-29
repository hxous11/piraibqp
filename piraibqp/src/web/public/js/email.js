// Asked once, the first time piraibqp is opened: an email address, then "Thank you".
import { api } from "./api.js";
import { fill, h } from "./dom.js";

/** Resolves when an address was given. */
export function askEmail() {
  return new Promise((resolve) => {
    const input = h("input", { class: "text", id: "email", type: "email", required: true, autocomplete: "email", placeholder: "you@example.com", maxlength: 254, "aria-label": "Email", "aria-describedby": "email-error" });
    const error = h("p", { class: "error small", id: "email-error", role: "alert" });
    const go = h("button", { class: "btn primary", type: "submit" }, "Continue");
    const form = h("form", { class: "email", onSubmit: async (e) => {
      e.preventDefault();
      go.disabled = true;
      fill(error, null);
      try {
        await api("email", { method: "POST", body: { email: input.value } });
        fill(d, h("h2", { id: "email-title", role: "status" }, "Thank you"));
        setTimeout(() => (d.close(), d.remove(), resolve()), 1400);
      } catch (err) {
        fill(error, err.message);
        go.disabled = false;
        input.focus();
      }
    } }, input, error, go);
    const d = h("dialog", { class: "ask", "aria-labelledby": "email-title", onCancel: (e) => e.preventDefault(), onKeydown: (e) => e.key === "Escape" && e.preventDefault() },
      h("h2", { id: "email-title" }, "Enter your email"), h("p", { class: "muted" }, "Asked once. It goes to the maker of piraibqp."), form);
    document.body.append(d);
    d.showModal();
    input.focus();
  });
}

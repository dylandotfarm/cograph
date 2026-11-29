/**
 * The secrets box of the fleet page: the names of the secrets of the fleet,
 * of the open project and of its threads, and a form to set one. A value
 * goes to the server and never comes back; agents read it as $NAME.
 */
import * as z from "zod/mini";
import { h, clear, act } from "./dom.js";
import { get, post } from "./api.js";
import { state } from "./state.js";
import { Ok, SecretInfo } from "../api/types.js";

type Scope = "fleet" | "project" | "thread";

/** The state of the box: its element, and the thread that the form sets a thread secret for. */
interface SecretsView { el: HTMLElement; thread: string }

async function load(v: SecretsView) {
  const q = new URLSearchParams();
  if (state.projectId) q.set("project", state.projectId);
  if (v.thread) q.set("thread", v.thread);
  const list = await get(`/api/secrets?${q}`, z.array(SecretInfo));
  paint(v, list);
}

function body(v: SecretsView, scope: Scope) {
  return { scope, project: state.projectId ?? undefined, thread: scope === "thread" ? v.thread : undefined };
}

function form(v: SecretsView): HTMLElement {
  const name = h("input.input", { placeholder: "NAME", spellcheck: "false", autocomplete: "off" }) as HTMLInputElement;
  const value = h("input.input", { type: "password", placeholder: "value", autocomplete: "new-password" }) as HTMLInputElement;
  const scope = h("select.input", null,
    h("option", { value: "fleet" }, "fleet"),
    state.projectId ? h("option", { value: "project", selected: true }, "this project") : null,
    state.threads.filter((t) => t.state === "active").map((t) => h("option", { value: `thread:${t.id}` }, `thread: ${t.title}`))) as HTMLSelectElement;
  const save = () => act(async () => {
    const [s, tid] = scope.value.split(":");
    if (tid) v.thread = tid;
    await post("/api/secrets", Ok, { ...body(v, s as Scope), name: name.value.trim().toUpperCase(), value: value.value });
    name.value = ""; value.value = "";
    await load(v);
  }, "saved");
  value.addEventListener("keydown", (e) => { if (e.key === "Enter") save(); });
  return h("div.secret-form", null, name, value, scope, h("button.small", { onclick: save }, "set"));
}

function paint(v: SecretsView, list: SecretInfo[]) {
  clear(v.el,
    h("div.secret-list", null, list.map((s) => h(`div.secret-row${s.hidden ? ".dim" : ""}`, null,
      h("b", null, s.name), h("span.dim", null, ` ${s.scope}${s.hidden ? " (overridden)" : ""} · ${s.set_by}`), h("span.spacer"),
      h("button.small.link", { title: "remove the secret", onclick: () => act(async () => { await post("/api/secrets/delete", Ok, { ...body(v, s.scope), name: s.name }); await load(v); }) }, "remove")))),
    form(v));
}

/** The secrets box, for the fleet page. */
export function secretsBox(): HTMLElement {
  const v: SecretsView = { el: h("div.secrets"), thread: state.threadId ?? "" };
  void load(v);
  return v.el;
}

/** A small helper to make DOM elements. */
import { errorMessage } from "../node/errors.js";

type Child = Node | string | number | null | undefined | false | Child[];
/** A handler of an event. The parameter is never, so a handler for any type of event fits. */
type AnyHandler = (e: never) => unknown;
/** "onclick" and the other known events: TypeScript knows the type of the event. */
type Handlers = { [K in keyof HTMLElementEventMap as `on${K}`]?: ((e: HTMLElementEventMap[K]) => unknown) | null };
type Style = Partial<Record<keyof CSSStyleDeclaration, string>>;
/** null, undefined and false give no attribute; true gives an empty attribute. */
type Value = string | number | boolean | null | undefined;
type Attrs = Handlers & { style?: Style | string; [name: string]: Value | AnyHandler | Style };

export function h(tag: string, attrs: Attrs | null = null, ...children: Child[]): HTMLElement {
  const [name, ...classes] = tag.split(".");
  const el = document.createElement(name || "div");
  if (classes.length) el.className = classes.join(" ");
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    // The DOM gives the handler the event of its name, so the cast is safe.
    if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    else if (k === "class") el.className += (el.className ? " " : "") + v;
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else if (k === "value") Object.assign(el, { value: v });
    else if (k === "checked") Object.assign(el, { checked: !!v });
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  append(el, children);
  return el;
}

function append(el: HTMLElement, children: Child[]) {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else el.append(c instanceof Node ? c : String(c));
  }
}

export function clear(el: HTMLElement, ...children: Child[]) {
  el.replaceChildren();
  append(el, children);
}

/** A panel with a title on its top border, in the look of a terminal UI. */
export function box(title: Child, body: Child, cls = "", right: Child = null): HTMLElement {
  return h(`section.box${cls ? "." + cls.split(" ").join(".") : ""}`, null,
    h("header.box-title", null, h("span.t", null, title), right ? h("span.r", null, right) : null),
    h("div.box-body", null, body));
}

export function ago(iso: string): string {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return `${Math.max(0, Math.floor(s))}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

export function toast(msg: string, kind: "info" | "error" = "info") {
  let host = document.getElementById("toasts");
  if (!host) { host = h("div#toasts"); host.id = "toasts"; document.body.append(host); }
  const t = h(`div.toast.${kind}`, null, msg);
  host.append(t);
  setTimeout(() => t.remove(), kind === "error" ? 8000 : 4000);
}

/** Run an async action and show its error. */
export async function act<T>(f: () => Promise<T>, ok?: string): Promise<T | undefined> {
  try {
    const r = await f();
    if (ok) toast(ok);
    return r;
  } catch (e) {
    toast(errorMessage(e), "error");
    return undefined;
  }
}

/** A tiny markdown: code blocks, inline code, bold, links, and line breaks. */
export function md(text: string): HTMLElement {
  const root = h("div.md");
  const parts = text.split(/```(?:\w*)\n?([\s\S]*?)```/g);
  parts.forEach((p, i) => {
    if (i % 2 === 1) { root.append(h("pre", null, p.replace(/\n$/, ""))); return; }
    for (const para of p.split(/\n{2,}/)) {
      if (!para.trim()) continue;
      const el = h("p");
      const lines = para.split("\n");
      lines.forEach((line, li) => {
        const tokens = line.split(/(`[^`]+`|\*\*[^*]+\*\*|https?:\/\/\S+)/g);
        for (const t of tokens) {
          if (!t) continue;
          if (t.startsWith("`") && t.endsWith("`")) el.append(h("code", null, t.slice(1, -1)));
          else if (t.startsWith("**") && t.endsWith("**")) el.append(h("b", null, t.slice(2, -2)));
          else if (/^https?:\/\//.test(t)) el.append(h("a", { href: t, target: "_blank", rel: "noreferrer" }, t));
          else el.append(t);
        }
        if (li < lines.length - 1) el.append(h("br"));
      });
      root.append(el);
    }
  });
  return root;
}

/**
 * Give a name to each pasted file that has none. A browser calls each pasted
 * picture "image.png", so the name gets the time and the type of the file.
 */
export function namePasted(files: File[]): File[] {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  return files.map((f, i) => {
    if (f.name && f.name !== "image.png") return f;
    const ext = (f.type.split("/")[1] || "png").replace("jpeg", "jpg").replace(/\+.*$/, "");
    return new File([f], `pasted-${stamp}${i ? `-${i}` : ""}.${ext}`, { type: f.type });
  });
}

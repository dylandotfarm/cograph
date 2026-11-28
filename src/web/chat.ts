/**
 * The list of the chat. Each turn of the agent folds into one row: the
 * message, a line that says what the agent did, the outputs and the reply.
 * A click on the line opens the turn: each tool call, each thought, each
 * event, in order. A turn of a person and the turns that agents started after
 * it fold into one group. Each output that the agent put in the space has its
 * own row; a click shows it in the space.
 *
 * The rows have keys. A paint builds only the rows whose items changed, so a
 * running turn does not paint the whole chat again.
 */
import { h } from "./dom.js";
import { state, emitLocal } from "./state.js";
import { selectPane } from "./main.js";
import { itemView, time } from "./items.js";
import { groupTurns, importsLabel, outputTitle, replyOf, rowsOf, runningTurn, type Group, type Imports, type Row, type Turn } from "../api/turns.js";
import type { Item } from "../api/types.js";

/** The keys of the rows that a person opened. They stay open when the chat paints again. */
const opened = new Set<string>();

/** A number for each item object. An update of an item makes a new object, so it gets a new number. */
const serials = new WeakMap<object, number>();
let nextSerial = 1;
function serial(o: object): number {
  let n = serials.get(o);
  if (n === undefined) { n = nextSerial++; serials.set(o, n); }
  return n;
}

/** The list element and its painted rows. Each handler of the list gets this object. */
export interface ChatList {
  el: HTMLElement;
  rows: Map<string, { sig: string; el: HTMLElement }>;
  items: Item[];
  running: boolean;
}

export function makeList(): ChatList {
  return { el: h("div.items"), rows: new Map(), items: [], running: false };
}

/** The work of a subagent goes under the tool call that started it. */
function parentOf(it: Item): string | undefined {
  return it.kind === "tool" || it.kind === "assistant" ? it.data.parent : undefined;
}

function isOutput(it: Item): boolean {
  return it.kind === "event" && it.data.event === "space" && !!it.data.itemId;
}

function rowTurns(r: Row): Turn[] {
  return r.kind === "group" ? groupTurns(r) : r.kind === "turn" ? [r] : [];
}

function rowItems(r: Row): Item[] {
  if (r.kind === "item") return [r.item];
  if (r.kind === "imports") return r.items;
  if (r.kind === "turn") return [...(r.start ? [r.start] : []), ...r.body, ...(r.end ? [r.end] : [])];
  return r.rows.flatMap(rowItems);
}

/** What a row was built from. The row is built again when this changes. */
function signature(r: Row, liveKey: string | null): string {
  const items = rowItems(r);
  const keys = [r.key, ...rowTurns(r).map((t) => t.key), ...items.filter((it) => it.kind === "tool").map((it) => `sub-${it.id}`)];
  return `${liveKey}|${keys.filter((k) => opened.has(k)).join(",")}|${items.map(serial).join(",")}`;
}

/** Paint the rows of `items`. `running` is true while the agent of the thread works. */
export function paintList(list: ChatList, items: Item[], running: boolean) {
  list.items = items;
  list.running = running;
  const atBottom = list.el.scrollHeight - list.el.scrollTop - list.el.clientHeight < 40;
  const rows = rowsOf(items);
  // Only the turn that runs is live, not a message that waits after it.
  const liveKey = running ? runningTurn(rows)?.key ?? null : null;
  const seen = new Set<string>();
  let cursor = list.el.firstChild;
  for (const r of rows) {
    const live = rowTurns(r).some((t) => t.key === liveKey);
    const sig = signature(r, live ? liveKey : null);
    seen.add(r.key);
    let painted = list.rows.get(r.key);
    if (!painted || painted.sig !== sig) {
      const el = rowView(list, r, live ? liveKey : null);
      if (painted) {
        if (cursor === painted.el) cursor = el;
        painted.el.replaceWith(el);
      }
      painted = { sig, el };
      list.rows.set(r.key, painted);
    }
    if (painted.el !== cursor) list.el.insertBefore(painted.el, cursor);
    else cursor = cursor.nextSibling;
  }
  for (const [key, p] of list.rows) if (!seen.has(key)) { p.el.remove(); list.rows.delete(key); }
  if (atBottom) list.el.scrollTop = list.el.scrollHeight;
}

function repaint(list: ChatList) {
  paintList(list, list.items, list.running);
}

/** `liveKey` is the key of the turn that runs, when it is in this row. */
function rowView(list: ChatList, r: Row, liveKey: string | null): HTMLElement {
  if (r.kind === "item") return isOutput(r.item) ? outputView(r.item) : itemView(r.item);
  if (r.kind === "turn") return turnView(list, r, r.key === liveKey, true);
  if (r.kind === "imports") return importsView(list, r);
  return groupView(list, r, liveKey);
}

/** Files that a person added one after the other. Closed, it is one line. Open, it shows each import. */
function importsView(list: ChatList, r: Imports): HTMLElement {
  const open = opened.has(r.key);
  const last = r.items[r.items.length - 1];
  return h("div.turn", null,
    foldHead(list, r.key, open, h("span.glyph", null, "◆"), h("span.label", null, importsLabel(r)), h("span.stats", null, time(last.created))),
    open ? h("div.fold-body", null, r.items.map((it) => itemView(it))) : null);
}

/** The line that opens and closes a fold. */
function foldHead(list: ChatList, key: string, open: boolean, ...content: (Node | string | null)[]): HTMLElement {
  return h(`div.fold-head${open ? ".open" : ""}`, {
    title: open ? "close" : "open: each step",
    onclick: () => { if (opened.has(key)) opened.delete(key); else opened.add(key); repaint(list); },
  }, h("span.caret", null, open ? "▾" : "▸"), ...content);
}

/** A turn. Closed, it shows its message, its line, its outputs and its reply. Open, it shows each item in order. */
function turnView(list: ChatList, t: Turn, live: boolean, withStart: boolean): HTMLElement {
  const el = h("div.turn");
  if (withStart && t.start) el.append(itemView(t.start));
  // A message that waits for its turn has nothing to fold yet.
  if (!t.body.length && !t.end && !live) return el;
  const open = opened.has(t.key);
  el.append(foldHead(list, t.key, open, ...turnHead(t, live)));
  el.append(...(open ? [h("div.fold-body", null, bodyView(list, t.body))] : highlights([t])));
  return el;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** What the agent did, for a turn with no summary: the start of its reply, or the count of its steps. */
function fallbackLabel(t: Turn): string {
  const reply = replyOf(t);
  if (reply?.kind === "assistant") {
    const first = reply.data.text.replace(/\s+/g, " ").trim().split(/(?<=[.!?])\s/)[0];
    return first.length > 90 ? first.slice(0, 89) + "…" : first;
  }
  return plural(t.body.filter((it) => it.kind === "tool").length, "step");
}

function turnHead(t: Turn, live: boolean): (Node | string)[] {
  const tools = t.body.filter((it) => it.kind === "tool" && !it.data.parent);
  const commits = t.body.filter((it) => it.kind === "change").length;
  const end = t.end;
  const failed = end?.kind === "error" || (end?.kind === "result" && !end.data.ok);
  const lastTool = tools[tools.length - 1];
  const label = live ? `working…${lastTool?.kind === "tool" ? ` ${lastTool.data.name} ${lastTool.data.summary}` : ""}`
    : end?.kind === "result" && end.data.summary ? end.data.summary
    : failed ? `ended: ${end?.kind === "result" ? end.data.error ?? "error" : end?.kind === "error" ? end.data.text : "error"}`
    : fallbackLabel(t);
  const stats = [plural(tools.length, "step"), commits ? plural(commits, "commit") : "",
    end?.kind === "result" && end.data.durationMs ? `${Math.round(end.data.durationMs / 1000)} s` : "",
    end?.kind === "result" && end.data.costUsd ? `$${end.data.costUsd.toFixed(2)}` : ""].filter(Boolean).join(" · ");
  return [
    h(`span.glyph${live ? ".live" : failed ? ".bad" : ""}`, null, live ? "◐" : failed ? "✕" : "◆"),
    h("span.label", { title: label }, label),
    h("span.stats", null, stats),
  ];
}

/** A group of turns. Closed, it shows the first message, its line, the outputs of all of its turns and the last reply. */
function groupView(list: ChatList, g: Group, liveKey: string | null): HTMLElement {
  const live = liveKey !== null;
  const turns = groupTurns(g);
  const first = turns[0];
  const open = opened.has(g.key);
  const el = h("div.group");
  if (first.start) el.append(itemView(first.start));
  el.append(foldHead(list, g.key, open, ...groupHead(g, turns, live)));
  if (!open) { el.append(...highlights(turns)); return el; }
  el.append(h("div.fold-body", null, g.rows.map((r) => r.kind === "turn" ? turnView(list, r, r.key === liveKey, r !== first) : rowView(list, r, null))));
  return el;
}

function groupHead(g: Group, turns: Turn[], live: boolean): (Node | string)[] {
  // The summary of a group is on the end of its last turn. While a new turn runs, the summary before it stays.
  let label = "";
  for (const t of [...turns].reverse()) {
    if (t.end?.kind === "result" && t.end.data.groupKey === g.key && t.end.data.groupSummary) { label = t.end.data.groupSummary; break; }
  }
  if (!label) label = turns.map((t) => (t.end?.kind === "result" && t.end.data.summary) || fallbackLabel(t)).join("; ");
  const by = [...new Set(turns.slice(1).map((t) => t.start?.author).filter(Boolean))].join(", ");
  return [
    h(`span.glyph${live ? ".live" : ""}`, null, live ? "◐" : "≡"),
    h("span.label", { title: label }, live ? `working… ${label}` : label),
    h("span.stats", null, `${plural(turns.length, "turn")}${by ? ` · with ${by}` : ""}`),
  ];
}

/** What a closed fold still shows: the messages, the outputs, the renders, the artifacts, the errors, and the last reply. */
function highlights(turns: Turn[]): HTMLElement[] {
  const out: HTMLElement[] = [];
  const artifacts: string[] = [];
  for (const t of turns) {
    for (const it of t.body) {
      if (isOutput(it)) out.push(outputView(it));
      // A message that a person wrote while the turn ran stays in sight.
      else if (it.kind === "user") out.push(itemView(it));
      else if (it.kind === "render" || it.kind === "review" || it.kind === "error") out.push(itemView(it));
      else if (it.kind === "event" && it.data.event === "artifact") artifacts.push(/the artifact (\S+)/.exec(it.data.text)?.[1] ?? "?");
    }
  }
  if (artifacts.length) {
    out.push(h("div.item.output.artifacts", { title: "open the artifacts", onclick: () => selectPane("artifacts") },
      h("span.glyph", null, "⇩"), h("span.label", null, `delivered ${plural(artifacts.length, "artifact")}`), h("span.dim", null, ` · ${artifacts.join(", ")}`)));
  }
  const reply = replyOf(turns[turns.length - 1]);
  if (reply) out.push(itemView(reply));
  return out;
}

/** The items of an open turn, in order. The work of a subagent folds under its tool call. */
function bodyView(list: ChatList, items: Item[]): HTMLElement[] {
  const kids = new Map<string, Item[]>();
  for (const it of items) {
    const p = parentOf(it);
    if (p) kids.set(p, [...(kids.get(p) ?? []), it]);
  }
  return items.filter((it) => !parentOf(it)).map((it) => {
    if (isOutput(it)) return outputView(it);
    const sub = kids.get(it.id);
    if (!sub) return itemView(it);
    const key = `sub-${it.id}`;
    const open = opened.has(key);
    return h("div.subagent", null, itemView(it),
      foldHead(list, key, open, h("span.label", null, `${plural(sub.filter((x) => x.kind === "tool").length, "step")} of the subagent`)),
      open ? h("div.fold-body", null, sub.map((x) => itemView(x))) : null);
  });
}

/** A card that the agent put in the space. A click shows it in the space. */
function outputView(it: Item): HTMLElement {
  if (it.kind !== "event" || !it.data.itemId) return itemView(it);
  const id = it.data.itemId;
  const title = outputTitle(it);
  const label = it.data.label ?? title;
  return h("div.item.output", { title: "show it in the space", onclick: () => showInSpace(id) },
    h("span.glyph", null, "▣"), h("span.label", null, label),
    label !== title ? h("span.dim", null, ` · ${title}`) : null,
    h("span.time", null, time(it.created)));
}

/** Show a card in the space of the open thread: move the view to it and mark it. */
export function showInSpace(itemId: string) {
  state.highlightId = itemId;
  if (state.pane !== "space") selectPane("space");
  emitLocal({ type: "highlight-item", itemId });
}

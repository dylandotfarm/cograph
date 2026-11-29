/**
 * The turns of a thread, from its items. The chat folds each turn into one
 * row, and a run of turns that agents started into one group. The server
 * uses the same rows to write the summary of a turn and of a group.
 *
 * A turn starts with a message and ends with the result of the session. A
 * message that arrives while a turn runs waits. When the agent reads it after
 * a tool call of that turn, the message is "folded": it stays in the body of
 * that turn. Else its turn starts after the turn before it ends, not at the
 * place of the message.
 */
import type { Item } from "./types.js";
import { parseImportReason } from "./imports.js";

/** One turn of the agent. */
export interface Turn {
  kind: "turn";
  /** The id of the message that started the turn, or of its first item. */
  key: string;
  /** The message that started the turn. */
  start: Item | null;
  /** The items of the turn, in order, between the message and the end. */
  body: Item[];
  /** The result or the error that ended the turn. It is null while the turn runs. */
  end: Item | null;
}

/** An item that is in no turn: an event between turns, a verdict of the reviewer. */
export interface Loose {
  kind: "item";
  key: string;
  item: Item;
}

/** A turn that a person started, and the turns that agents started after it. */
export interface Group {
  kind: "group";
  key: string;
  rows: (Turn | Loose)[];
}

/** Files that one person added to the project, one after the other. The chat shows them as one row. */
export interface Imports {
  kind: "imports";
  key: string;
  items: Item[];
}

export type Row = Turn | Loose | Group | Imports;

/** True when the item ends a turn. An error of the session has no author; an error of the reviewer has one. */
function endsTurn(it: Item): boolean {
  return it.kind === "result" || (it.kind === "error" && it.author === null);
}

/** The turns and the loose items, in order. */
export function turnsOf(items: Item[]): (Turn | Loose)[] {
  const out: (Turn | Loose)[] = [];
  const waiting: Item[] = [];
  let open: Turn | null = null;
  const begin = (start: Item) => {
    open = { kind: "turn", key: start.id, start, body: [], end: null };
    out.push(open);
  };
  for (const it of items) {
    if (it.kind === "user") {
      if (open && it.data.folded) (open as Turn).body.push(it);
      else if (open) waiting.push(it);
      else begin(it);
    } else if (open && endsTurn(it)) {
      (open as Turn).end = it;
      open = null;
      const next = waiting.shift();
      if (next) begin(next);
    } else if (open) (open as Turn).body.push(it);
    else out.push({ kind: "item", key: it.id, item: it });
  }
  // The messages that still wait: each one starts a turn later.
  for (const it of waiting) out.push({ kind: "turn", key: it.id, start: it, body: [], end: null });
  return out;
}

/**
 * The turn that runs while the agent works: the first turn with no end. The
 * turns after it are messages that wait in the queue.
 */
export function runningTurn(rows: Row[]): Turn | null {
  for (const r of rows) {
    for (const t of r.kind === "group" ? groupTurns(r) : r.kind === "turn" ? [r] : []) if (!t.end) return t;
  }
  return null;
}

/** True when a person wrote the message that started the turn. A message of the merge queue comes from "cograph". */
export function startedByPerson(t: Turn): boolean {
  const s = t.start;
  return !!s && s.kind === "user" && s.data.authorKind === "person" && s.author !== "cograph";
}

/**
 * The rows of the chat. A turn that a person started, and the turns that
 * agents started after it, become one group when there are two turns or more.
 * The loose items between those turns go into the group. The loose items
 * after the last turn of a group stay outside it.
 */
export function rowsOf(items: Item[]): Row[] {
  const out: Row[] = [];
  let run: (Turn | Loose)[] = [];
  let loose: Loose[] = [];
  const close = () => {
    const turns = run.filter((r) => r.kind === "turn").length;
    if (turns >= 2) out.push({ kind: "group", key: `group-${run[0].key}`, rows: run });
    else out.push(...run);
    out.push(...loose);
    run = [];
    loose = [];
  };
  for (const r of turnsOf(items)) {
    if (r.kind === "item") { loose.push(r); continue; }
    if (startedByPerson(r) || run.length === 0) close();
    else { run.push(...loose); loose = []; }
    run.push(r);
  }
  close();
  return foldImports(out);
}

/** The person of a loose import, or null for any other row. */
function importer(r: Row): string | null {
  return r.kind === "item" && r.item.kind === "change" && r.item.data.kind === "import" ? r.item.author ?? "" : null;
}

/** Two or more imports of one person, one after the other, become one row. */
export function foldImports(rows: Row[]): Row[] {
  const out: Row[] = [];
  for (let i = 0; i < rows.length;) {
    const who = importer(rows[i]);
    let j = i + 1;
    if (who !== null) while (j < rows.length && importer(rows[j]) === who) j++;
    if (j - i >= 2) {
      const items = rows.slice(i, j).map((r) => (r as Loose).item);
      out.push({ kind: "imports", key: `imports-${items[0].id}`, items });
    } else out.push(rows[i]);
    i = j;
  }
  return out;
}

/** The path in the project of each import of a row, from the reason of its change. */
export function importPaths(r: Imports): (string | undefined)[] {
  return r.items.map((it) => (it.kind === "change" ? parseImportReason(it.data.reason)?.path : undefined));
}

/**
 * The line of a row of imports. The small model writes it, for example
 * "dylan added 2 storyboard images and a reference video". Until it does,
 * the line names the count and the folder: "dylan added 12 files to assets/images".
 */
export function importsLabel(r: Imports): string {
  const who = r.items[0].author ?? "someone";
  const last = r.items[r.items.length - 1];
  // A line of the model that does not start with "added" does not read well after the name of the person.
  const ok = last.kind === "change" && last.data.runSize === r.items.length && /^added\b/.test(last.data.runSummary ?? "");
  if (ok) return `${who} ${last.data.runSummary}`;
  return `${who} ${importsCount(r)}`;
}

/** The plain line of a row of imports, with no person: the count and the folder. The model starts from it. */
export function importsCount(r: Imports): string {
  const dirs = new Set(importPaths(r).map((p) => p?.replace(/\/[^/]*$/, "")));
  const dir = dirs.size === 1 ? [...dirs][0] : undefined;
  return `added ${r.items.length} files to ${dir ?? "the project"}`;
}

/** The turns of a group, in order. */
export function groupTurns(g: Group): Turn[] {
  return g.rows.filter((r): r is Turn => r.kind === "turn");
}

/** The items of a turn that its agent put in the space. */
export function outputsOf(t: Turn): Item[] {
  return t.body.filter((it) => it.kind === "event" && it.data.event === "space" && !!it.data.itemId);
}

/** The last words of the agent in a turn that ended: its reply to the message. */
export function replyOf(t: Turn): Item | null {
  if (!t.end) return null;
  for (let i = t.body.length - 1; i >= 0; i--) {
    const it = t.body[i];
    if (it.kind === "assistant" && !it.data.parent) return it;
  }
  return null;
}

/** The title of a card in the space, from an event of the agent. An old event has the title only in its text. */
export function outputTitle(it: Item): string {
  if (it.kind !== "event") return "";
  return it.data.title ?? /"(.*)"/.exec(it.data.text)?.[1] ?? it.data.text;
}

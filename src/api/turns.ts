/**
 * The turns of a thread, from its items. The chat folds each turn into one
 * row, and a run of turns that agents started into one group. The server
 * uses the same rows to write the summary of a turn and of a group.
 *
 * A turn starts with a message and ends with the result of the session. A
 * message that arrives while a turn runs waits in a queue, so its turn starts
 * after the turn before it ends, not at the place of the message.
 */
import type { Item } from "./types.js";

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

export type Row = Turn | Loose | Group;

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
      if (open) waiting.push(it);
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
  return out;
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

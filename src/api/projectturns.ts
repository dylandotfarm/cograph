/**
 * The turns of the chat of a project agent. The chat folds the tool calls of
 * each turn into one line, and shows the message of the person and the reply.
 *
 * A turn starts with a message of a person and ends with a "result" or an
 * "error". The project agent answers one message at a time, so a message
 * that comes while a turn runs starts its turn after that turn ends.
 *
 * Each row of the agent names in `of` the message of the person that its turn
 * answers, so a turn gets its rows by that name. A turn that ends with no
 * result, for example when the server stops, then moves no reply to the
 * wrong message.
 *
 * Rows from before `of` use the order of the chat: a message that comes
 * while a turn runs waits for the result of that turn. A chat from before
 * the "result" messages has no ends. In such a chat, each message of a
 * person ends the turn before it.
 */
import type { ProjectMessage } from "./types.js";

export interface ProjectTurn {
  /** The seq of the first message of the turn. */
  key: string;
  /** The message of the person that started the turn, or null for messages before the first one. */
  start: ProjectMessage | null;
  /** The messages of the agent, in order: its words and its tool calls. */
  body: ProjectMessage[];
  /** The result or the error that ended the turn. */
  end: ProjectMessage | null;
  /** True when the turn ended. A turn of an old chat can end with no result. */
  done: boolean;
}

function endsTurn(m: ProjectMessage): boolean {
  return m.kind === "result" || m.kind === "error";
}

/** The turns of the chat, in order. */
export function projectTurns(messages: ProjectMessage[]): ProjectTurn[] {
  const split = firstMarked(messages);
  const out = [...orderTurns(messages.slice(0, split)), ...markedTurns(messages.slice(split))];
  // The agent answers in order. A turn before a turn that started does not run: it ended, or it got no answer.
  let started = false;
  for (const t of [...out].reverse()) {
    if (started) t.done = true;
    if (t.body.length || t.end) started = true;
  }
  return out;
}

/** The index of the first row of the rows that name their turn: the message that the first named row answers, or that row. */
function firstMarked(messages: ProjectMessage[]): number {
  const i = messages.findIndex((m) => m.data.of !== undefined);
  if (i < 0) return messages.length;
  const start = messages.findIndex((m) => m.kind === "user" && m.seq === messages[i].data.of);
  return start >= 0 && start < i ? start : i;
}

/** Each message of a person starts a turn, and each row of the agent goes to the turn that it names. */
function markedTurns(messages: ProjectMessage[]): ProjectTurn[] {
  const out: ProjectTurn[] = [];
  const bySeq = new Map<number, ProjectTurn>();
  const begin = (start: ProjectMessage | null, key: number) => {
    const t: ProjectTurn = { key: String(key), start, body: [], end: null, done: false };
    out.push(t);
    return t;
  };
  for (const m of messages) {
    if (m.kind === "user") { bySeq.set(m.seq, begin(m, m.seq)); continue; }
    const of = m.data.of;
    let t = of === undefined ? out[out.length - 1] : bySeq.get(of);
    if (!t) { t = begin(null, m.seq); if (of !== undefined) bySeq.set(of, t); }
    if (endsTurn(m)) { t.end = m; t.done = true; } else t.body.push(m);
  }
  return out;
}

/** The turns of rows that do not name their turn, by the order of the chat. */
function orderTurns(messages: ProjectMessage[]): ProjectTurn[] {
  const legacy = !messages.some((m) => m.kind === "result");
  const out: ProjectTurn[] = [];
  const waiting: ProjectMessage[] = [];
  let open: ProjectTurn | null = null;
  const begin = (start: ProjectMessage | null, key: number) => {
    const t: ProjectTurn = { key: String(key), start, body: [], end: null, done: false };
    out.push(t);
    return t;
  };
  for (const m of messages) {
    if (m.kind === "user") {
      if (open && !legacy) waiting.push(m);
      else open = begin(m, m.seq);
    } else if (endsTurn(m) && open) {
      open.end = m;
      open.done = true;
      const next = waiting.shift();
      open = next ? begin(next, next.seq) : null;
    } else {
      open ??= begin(null, m.seq);
      if (endsTurn(m)) { open.end = m; open.done = true; open = null; } else open.body.push(m);
    }
  }
  for (const m of waiting) out.push({ key: String(m.seq), start: m, body: [], end: null, done: false });
  // In an old chat, only the last turn can still run.
  if (legacy) for (const t of out.slice(0, -1)) t.done = true;
  return out;
}

/** The last words of the agent in a turn. */
export function projectReply(t: ProjectTurn): ProjectMessage | null {
  for (let i = t.body.length - 1; i >= 0; i--) if (t.body[i].kind === "assistant") return t.body[i];
  return null;
}

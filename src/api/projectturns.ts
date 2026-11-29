/**
 * The turns of the chat of a project agent. The chat folds the tool calls of
 * each turn into one line, and shows the message of the person and the reply.
 *
 * A turn starts with a message of a person and ends with a "result" or an
 * "error". The project agent answers one message at a time, so a message
 * that comes while a turn runs starts its turn after that turn ends.
 *
 * A chat from before the "result" messages has no ends. In such a chat, each
 * message of a person ends the turn before it.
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

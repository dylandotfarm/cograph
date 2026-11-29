/**
 * Agent sessions: one Claude Agent SDK session for each thread.
 *
 * Each message goes to the session at once, also while a turn runs. The
 * Claude CLI keeps it until the next tool call of the turn ends, and then
 * gives it to the model with the result of that call. A message that comes
 * after the last tool call of a turn starts the next turn. The CLI tells the
 * state of each message with a `command_lifecycle` frame. Each message shows
 * the name of its writer.
 */
import { query, type Query, type SDKMessage, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { existsSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join, relative } from "node:path";
import type { App, Actor, Display } from "./app.js";
import { PKG_ROOT } from "./app.js";
import type { ThreadRow } from "./db.js";
import { errorMessage } from "../node/errors.js";
import { findClaude, imageBlock, inputField, type UserContent } from "./claude.js";
import { summarizeTurn } from "./summary.js";
import { recountBehind } from "./behind.js";
import { redact, secretEnv } from "./secrets.js";

interface Queued {
  text: string;
  author: string;
  images?: { path: string; mime: string }[];
  itemId: string;
  /** True when the chat shows the message as queued: a turn ran when it came. */
  queued: boolean;
}

/** A message that went to the session, and that no turn has finished. */
interface Pending extends Queued {
  /** The uuid of the message in the session. The CLI names it in each `command_lifecycle` frame. */
  uuid: ReturnType<typeof randomUUID>;
  /** True when the model has the message. */
  started: boolean;
}

/** A frame of the CLI about one message: queued, started, completed or cancelled. The SDK types do not have it. */
export function lifecycleOf(m: unknown): { uuid: string; state: string } | null {
  if (!m || typeof m !== "object") return null;
  const f = m as Record<string, unknown>;
  if (f.type !== "command_lifecycle" || typeof f.command_uuid !== "string" || typeof f.state !== "string") return null;
  return { uuid: f.command_uuid, state: f.state };
}

export function preamble(t: ThreadRow): string {
  const kindHint: Record<string, string> = {
    script: "This thread works on the brief, the script and the shot list (brief.md, script.md). Nothing renders here.",
    board: "This thread makes or changes a board in boards/. A person reviews the board in the client, draws on its frames and writes notes. Use `cograph still` to look at a board frame.",
    shot: "This thread builds one shot in shots/. Render it with `cograph render shot:<id>` when it is ready for review.",
    sequence: "This thread assembles approved shots into a sequence in sequences/, with sound. Render it with `cograph render sequence:<id>`.",
    sound: "This thread makes sound cues in sound/ and places them in shots or sequences.",
    edit: "This thread assembles edit.json. Deliver the formats that a person asks for as artifacts.",
    merge: "This thread merges an approved branch into main. Read the change logs of both sides with `cograph changes`, and keep the intent of both.",
    skill: "This thread writes or changes a skill for the skill library. Read the part \"Make a skill\" of the `cograph` skill. Start the skill with `cograph skills new <name> --scope all` and write it in the folder that the command prints, not in your worktree. To learn from public skills and scripts, run `cograph skills scout \"<what the skill does>\"`: it returns URLs, licenses and notes. Never run code from a source that you did not read. Write the sources in `source` of skill.json. Finish with `cograph skills submit <name> -m \"<why>\"`. A person approves the skill.",
    extension: "This thread builds or changes an extension of cograph: a panel, an action, a skill for agents, or a theme. Read `cograph ext guide` first. A project extension goes in extensions/<name>/ of your worktree (`cograph ext new <name> --scope project`) and lands with `cograph change` and the merge queue, like other work. After each change run `cograph ext check <name>` and `cograph ext shot <name>`, and read the PNG. `cograph ext logs <name>` has the errors of the panel in the browsers of people. Never change the code of cograph itself.",
    general: "",
  };
  return [
    "# cograph",
    "",
    `You are the agent of a cograph thread. cograph is a system for motion-graphics work with many agents and many people. Your thread is "${t.title}" (kind: ${t.kind}, id: ${t.id.slice(0, 8)}).`,
    `Your working directory is a git worktree on the branch ${t.branch}. Work only in this directory. The one exception is the folder of a skill for all projects that \`cograph skills new --scope all\` prints.`,
    kindHint[t.kind] ?? "",
    "",
    "Read the `cograph` skill before you start, and the `cograph-format` skill before you write a project file.",
    "When a request names an app or needs one (Premiere, After Effects, Blender, Nuke and others), run `cograph skills find \"<the request>\"` first, then `cograph skills read <name>` for each skill that you need, and follow it. The tool skills are in a library on the server, not in your skill list.",
    "When a person asks you to make a skill (\"log the thought process behind that effect as a skill\", \"watch this video and make a skill for it\"), read the part \"Make a skill\" of the `cograph` skill first.",
    "Extensions add panels, actions, skills and themes to cograph. `cograph ext list` shows the extensions that you can use; run their actions with `cograph ext run`. When a person asks you to change cograph itself (a panel, a tool, the colors), build an extension: read `cograph ext guide` first.",
    "Run `cograph files` first: it lists the notes in docs/, the assets that people supplied (with the family inside each font file), the artifacts and the source. Read docs/, brief.md and script.md. When a person names a file loosely (\"use Some Font\"), match it to these files yourself, and ask if two could match. When a person tells you something a later agent must know (the brand colour, a type rule), write it in docs/ and commit it.",
    "The loop:",
    "1. Change the project files. Run `cograph validate` after each change.",
    "2. Look at your work: `cograph still <target> --frame N` writes a PNG, and `cograph render <target> --draft` makes a quick contact sheet. Read the PNG files to see them.",
    "3. Commit with `cograph change -m \"<why>\"` (add `--note <id>` for each review note that the change answers). Do not use `git commit` directly.",
    "4. Put what a person should review in the space of this thread. A render goes there by itself (`cograph render <target>`; the automated checks and a reviewer agent run on it). Put anything else there with `cograph show`: an image, a video, a sound, any file, `board:<id>`, `preview:<target>` (a draft render that the server makes), or `--text \"...\"`. The space is free: show what fits the task, in the form that fits it.",
    "5. When a person asks for an artifact, make the file in the format that they ask for (any format: a PSD, an SVG, a zip of an After Effects collect, p5.js code, a text file), with any tool you have. Deliver it with `cograph artifact <file> --of <the approved item> --request \"<what they asked for>\"`. An artifact can deliver an approved item in another format.",
    "6. Stop the turn and say what you did. Feedback comes in the chat: text, files and cards from the space, and drawovers (an image of a drawing plus a JSON of its shapes; `cograph crop <id> --shape N` gives a full-size crop of one shape). Answer it, then show the next version.",
    "",
    "A person does not read each message of a turn. The chat folds the turn into one row and shows only your last message. Make the last message complete: what you did, what you found, what you showed in the space, and what the person must decide or do. Do not refer to an earlier message of the turn for these.",
    "Messages start with the name of the person who wrote them. Several people can write to this thread.",
    "A message of a person can come while you work. You get it when your tool call ends, with the result of that call. Read it, and change what you do when it asks for a change.",
    "To wait for something (a render, a job on another server, a file), run `cograph wait <time>` (for example `cograph wait 10m`), or `cograph wait <time> --render <id>`. Do not run `sleep`: a message of a person stops `cograph wait` at once, and `sleep` keeps the message from you until it ends. `cograph render` also stops its wait for a message, and the render goes on. Give the Bash call a timeout that is longer than the wait, up to 3600000 ms.",
    "When you need an answer from a person before you can continue, run `cograph ask \"<question>\"`, then stop the turn. Do not use it for a turn that only reports what you did.",
    "Never merge a branch and never push. An approval by a person puts the branch into the merge queue.",
    "Secrets (API keys) are in your environment by name: `cograph env` lists the names. Read $NAME in a command or a script, and never print a value. When a key is missing, say which name a person must set in the secrets box of the fleet page (click machines in the sidebar); never ask a person to paste a key into the chat.",
  ].join("\n");
}

function summarize(name: string, input: unknown, cwd: string): string {
  const rel = (p: unknown) => String(typeof p === "string" && p.startsWith(cwd) ? relative(cwd, p) || "." : p);
  const f = (key: string) => inputField(input, key);
  switch (name) {
    case "Bash": return String(f("command") ?? "").slice(0, 300);
    case "Read": case "Write": case "Edit": case "NotebookEdit": return rel(f("file_path") ?? "");
    case "Glob": return String(f("pattern") ?? "");
    case "Grep": return `${f("pattern") ?? ""}${f("path") ? ` in ${rel(f("path"))}` : ""}`;
    case "Skill": return String(f("skill") ?? f("command") ?? "");
    case "TodoWrite": { const todos = f("todos"); return `${Array.isArray(todos) ? todos.length : 0} todos`; }
    default: {
      const s = JSON.stringify(input ?? {});
      return s.length > 200 ? s.slice(0, 200) + "…" : s;
    }
  }
}

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((c: { type?: string; text?: string }) => (c.type === "text" ? c.text : c.type === "image" ? "[image]" : "")).join("\n");
  return "";
}

/** The input of one query. Each query has its own, so a dead query never takes a message. */
interface Inbox {
  items: SDKUserMessage[];
  wake: (() => void) | null;
  closed: boolean;
}

function closeInbox(box: Inbox | null) {
  if (!box) return;
  box.closed = true;
  const w = box.wake;
  box.wake = null;
  w?.();
}

class Session {
  private q: Query | null = null;
  private inbox: Inbox | null = null;
  private closed = false;
  private toolItems = new Map<string, string>();
  private idleTimer: NodeJS.Timeout | null = null;
  /** True from the first message until no message waits for a turn. */
  busy = false;
  /** True between the start of a turn and its result. A message that starts in an open turn joins it. */
  private turnOpen = false;
  /** True when the CLI sent a `command_lifecycle` frame. An older CLI sends none. */
  private lifecycle = false;
  /** The messages that went to the session, by uuid, in the order that they came. */
  pending = new Map<string, Pending>();

  constructor(private app: App, private threadId: string, private onGone: () => void) {}

  private thread(): ThreadRow {
    return this.app.thread(this.threadId);
  }

  /** The messages that the model does not have yet: they wait for the end of a tool call or of the turn. */
  waiting(): number {
    return [...this.pending.values()].filter((p) => !p.started).length;
  }

  enqueue(m: Queued) {
    const p: Pending = { ...m, uuid: randomUUID(), started: false };
    this.pending.set(p.uuid, p);
    this.deliver(p);
  }

  /** Give a message to the session. While a turn runs, the CLI keeps it until the next tool call ends. */
  private deliver(p: Pending) {
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
    if (!this.busy) {
      this.busy = true;
      this.app.asked.delete(this.threadId);
      this.app.updateThread(this.threadId, { status: "running" });
    }
    const content: UserContent = [{ type: "text", text: `${p.author}: ${p.text}` }];
    for (const img of p.images ?? []) {
      if (!existsSync(img.path)) continue;
      content.push(imageBlock(img.mime, readFileSync(img.path)));
    }
    if (!this.q || !this.inbox) this.start();
    const box = this.inbox!;
    box.items.push({ type: "user", message: { role: "user", content }, parent_tool_use_id: null, uuid: p.uuid });
    const w = box.wake;
    box.wake = null;
    w?.();
    // An older CLI sends no lifecycle frames. A message that comes when no turn runs starts a turn at once.
    if (!this.lifecycle && !this.turnOpen) this.started(p.uuid);
  }

  /** The CLI cancelled a message that the model did not get. */
  private cancelled(uuid: string) {
    const p = this.pending.get(uuid);
    if (!p || p.started) return;
    this.pending.delete(uuid);
    this.busy = this.turnOpen || this.pending.size > 0;
  }

  /** The model has the message: at the start of a turn, or in a turn that runs. */
  private started(uuid: string) {
    const p = this.pending.get(uuid);
    if (!p || p.started) return;
    p.started = true;
    const folded = this.turnOpen;
    this.turnOpen = true;
    if (p.queued || folded) this.app.updateItem(p.itemId, { queued: false, ...(folded ? { folded: true } : {}) });
  }

  /** A turn ended. The messages that it answered are done; the others start the next turn. */
  private finished(answered: string[] | undefined) {
    this.turnOpen = false;
    const before = this.pending.size;
    for (const u of answered ?? []) this.pending.delete(u);
    for (const [u, p] of this.pending) if (p.started) this.pending.delete(u);
    // An older CLI tells nothing about the messages. It answers one message in each turn, and the next message starts the next turn.
    if (!this.lifecycle) {
      if (this.pending.size === before) this.pending.delete(this.pending.keys().next().value!);
      const next = this.pending.keys().next();
      if (!next.done) this.started(next.value);
    }
    this.busy = this.pending.size > 0;
  }

  private async *stream(box: Inbox): AsyncGenerator<SDKUserMessage> {
    while (!box.closed) {
      if (box.items.length) { yield box.items.shift()!; continue; }
      await new Promise<void>((r) => (box.wake = r));
    }
  }

  private start() {
    const t = this.thread();
    const app = this.app;
    const binDir = join(PKG_ROOT, "bin");
    const env: Record<string, string> = {
      ...(process.env as Record<string, string>),
      // The secrets of the fleet, the project and the thread. The variables of cograph go after them, so a secret cannot take their place.
      ...secretEnv(app, { projectId: t.project_id, threadId: t.id }),
      COGRAPH_URL: `http://127.0.0.1:${app.config.port}`,
      COGRAPH_TOKEN: t.token,
      COGRAPH_THREAD_ID: t.id,
      COGRAPH_PROJECT_ID: t.project_id,
      PATH: `${binDir}:${process.env.PATH ?? ""}`,
      // Yjs, for a script that changes a shared document of an extension room.
      COGRAPH_YJS: join(PKG_ROOT, "node_modules", "yjs", "dist", "yjs.mjs"),
      // A Bash call of `cograph wait` or `cograph render` can run for an hour. A message of a person stops it early.
      BASH_MAX_TIMEOUT_MS: "3600000",
    };
    delete env.NODE_ENV;
    const resume = t.session_id && existsSync(t.worktree) ? t.session_id : undefined;
    const box: Inbox = { items: [], wake: null, closed: false };
    this.inbox = box;
    const q = query({
      prompt: this.stream(box),
      options: {
        cwd: t.worktree,
        env,
        resume,
        model: t.model ?? app.config.model ?? undefined,
        pathToClaudeCodeExecutable: findClaude(app),
        permissionMode: "bypassPermissions",
        allowDangerouslySkipPermissions: true,
        settingSources: ["project"],
        systemPrompt: { type: "preset", preset: "claude_code", append: preamble(t) },
      },
    });
    this.q = q;
    this.consume(q, box).catch((e) => this.fail(q, errorMessage(e)));
  }

  private async consume(q: Query, box: Inbox) {
    for await (const m of q) this.handle(m);
    // The stream ended: the session process is gone.
    closeInbox(box);
    if (this.q === q) {
      this.q = null;
      this.inbox = null;
      if (this.busy) this.fail(q, "the agent session ended");
    }
  }

  /** The query `q` failed. The next message starts a new query with a new inbox. */
  private fail(q: Query, message: string) {
    if (this.q !== q && this.q !== null) return;
    try { q.close(); } catch { /* already closed */ }
    closeInbox(this.inbox);
    this.inbox = null;
    try { this.app.addItem(this.threadId, "error", null, { text: message }); } catch { /* the thread is gone */ }
    this.q = null;
    this.turnOpen = false;
    // The messages that the failed turn had are gone with it. When it had none, the first message goes, so a session that fails at once does not fail again for ever.
    const had = [...this.pending.values()].filter((p) => p.started);
    for (const p of had.length ? had : [...this.pending.values()].slice(0, 1)) this.pending.delete(p.uuid);
    this.busy = false;
    try { this.app.updateThread(this.threadId, { status: "error" }); } catch { /* the thread is gone */ }
    // The other messages go to a new session.
    for (const p of this.pending.values()) this.deliver(p);
  }

  private handle(m: SDKMessage) {
    // A closed session already ended its turn. A late message of its query must not add to the chat.
    if (this.closed) return;
    const app = this.app;
    const tid = this.threadId;
    const cwd = this.thread().worktree;
    const life = lifecycleOf(m);
    if (life) {
      this.lifecycle = true;
      if (life.state === "started") this.started(life.uuid);
      else if (life.state === "cancelled") this.cancelled(life.uuid);
      return;
    }
    switch (m.type) {
      case "system":
        if (m.subtype === "init" && m.session_id) {
          app.db.update("threads", tid, { session_id: m.session_id });
        }
        return;
      case "assistant": {
        // The work of a subagent goes under the tool call that started it.
        const parent = m.parent_tool_use_id ? this.toolItems.get(m.parent_tool_use_id) : undefined;
        for (const b of m.message?.content ?? []) {
          if (b.type === "text" && b.text?.trim()) app.addItem(tid, "assistant", "agent", { text: redact(app, b.text), parent });
          else if (b.type === "tool_use") {
            const row = app.addItem(tid, "tool", "agent", { name: b.name, summary: redact(app, summarize(b.name, b.input, cwd)), status: "running", parent });
            this.toolItems.set(b.id, row.id);
          }
        }
        return;
      }
      case "user": {
        const content = m.message?.content;
        if (!Array.isArray(content)) return;
        for (const b of content) {
          if (b.type !== "tool_result") continue;
          const itemId = this.toolItems.get(b.tool_use_id);
          if (!itemId) continue;
          const text = redact(app, resultText(b.content));
          app.updateItem(itemId, { status: b.is_error ? "error" : "done", output: text.length > 4000 ? text.slice(0, 4000) + "\n…" : text });
          this.toolItems.delete(b.tool_use_id);
        }
        return;
      }
      case "result": {
        const end = app.addItem(tid, "result", null, {
          ok: m.subtype === "success" && !m.is_error,
          durationMs: m.duration_ms, costUsd: m.total_cost_usd, turns: m.num_turns,
          error: m.subtype !== "success" ? m.subtype : undefined,
        });
        summarizeTurn(app, tid, end.id).catch((e) => console.error("turn summary:", e));
        this.finished(m.user_message_uuids);
        // A message that came after the last tool call starts the next turn, so the agent still works.
        if (!this.busy) app.updateThread(tid, { status: app.asked.delete(tid) ? "question" : "done" });
        // The agent can merge main or commit in its turn.
        recountBehind(app, app.thread(tid).project_id);
        if (!this.busy) this.armIdle();
        return;
      }
      default:
        return;
    }
  }

  /** Close an idle session after ten minutes. The next message resumes it. */
  private armIdle() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => { if (!this.busy) this.close(); }, 10 * 60 * 1000);
    this.idleTimer.unref();
  }

  async interrupt() {
    if (this.q && this.busy) await this.q.interrupt().catch(() => {});
  }

  close() {
    this.closed = true;
    // A turn that a stop cuts off gets its end here, or the chat counts the next turn as part of it.
    if (this.busy) {
      this.busy = false;
      try { this.app.addItem(this.threadId, "result", null, { ok: false, error: "stopped" }); } catch { /* the thread is gone */ }
    }
    this.pending.clear();
    closeInbox(this.inbox);
    this.inbox = null;
    try { this.q?.close(); } catch { /* already closed */ }
    this.q = null;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.onGone();
  }
}

export class Agents {
  private sessions = new Map<string, Session>();

  constructor(private app: App) {
    app.onThreadMessage = (thread, text, actor, images, display) => this.send(thread, text, actor, images, display);
    app.onThreadStop = async (id) => this.stop(id);
    // A server that stopped during a turn left threads that say "running", and turns with no end.
    for (const t of app.db.all<{ id: string }>("SELECT id FROM threads WHERE status IN ('running', 'starting')")) {
      app.addItem(t.id, "result", null, { ok: false, error: "the server stopped" });
    }
    app.db.run("UPDATE threads SET status = 'idle' WHERE status IN ('running', 'starting')");
  }

  private session(threadId: string): Session {
    let s = this.sessions.get(threadId);
    if (!s) {
      s = new Session(this.app, threadId, () => { if (this.sessions.get(threadId) === s) this.sessions.delete(threadId); });
      this.sessions.set(threadId, s);
    }
    return s;
  }

  send(thread: ThreadRow, text: string, actor: Actor, images?: { path: string; mime: string }[], display?: Display) {
    const s = this.session(thread.id);
    const queued = s.busy;
    const item = this.app.addItem(thread.id, "user", actor.name, {
      text: display ? display.text : text, chips: display?.chips ?? [], authorKind: actor.kind, queued,
      images: (images ?? []).map((i) => relative(thread.worktree, i.path)),
    });
    s.enqueue({ text, author: actor.name, images, itemId: item.id, queued });
  }

  async interrupt(threadId: string) {
    await this.sessions.get(threadId)?.interrupt();
  }

  async stop(threadId: string) {
    const s = this.sessions.get(threadId);
    if (!s) return;
    await s.interrupt();
    s.close();
    this.sessions.delete(threadId);
  }

  /** The messages of a thread that its agent does not have yet. */
  queueLength(threadId: string): number {
    return this.sessions.get(threadId)?.waiting() ?? 0;
  }

  async stopAll() {
    for (const id of [...this.sessions.keys()]) await this.stop(id);
  }
}

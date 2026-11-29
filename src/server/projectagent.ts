/**
 * The project agent: one agent session for each project. A person talks to
 * it in the project view. It does the work of the project at a level above
 * one thread: the threads, the merge queue, the assets, the artifacts of
 * approved work, and the fleet.
 *
 * It runs in the main checkout of the project and does not commit there:
 * work reaches main only through the merge queue. Each message takes one
 * turn; the next message of the project waits for it. The chat of each
 * project is in the table `project_messages`.
 */
import { query, tool, createSdkMcpServer, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { join } from "node:path";
import type { Actor } from "./app.js";
import { HttpError, PKG_ROOT } from "./app.js";
import { now, type ProjectMessageRow } from "./db.js";
import type { ProjectMessage } from "../api/types.js";
import { errorMessage } from "../node/errors.js";
import { findClaude, inputField } from "./claude.js";
import type { CoreServices } from "./routes/common.js";
import * as ops from "./projectops.js";
import { extensionPrompt, extensionTools } from "./ext/agenttools.js";
import { redact, secretEnv } from "./secrets.js";

const TOOL_PREFIX = "mcp__project__";

/** What the project agent reads before each turn. */
function prompt(s: CoreServices, projectId: string): string {
  const p = s.app.project(projectId);
  return [
    "# cograph project agent",
    "",
    `You are the project agent of the cograph project "${p.name}" (id: ${p.id}). cograph is a tool for motion-graphics work with many agents and many people. A thread is one agent on one branch, for one task. A person talks to you in the project view, to do the work of the project without a thread.`,
    "",
    "Use the project tools:",
    "- Threads: list them, read what each one did, write to its agent, make a new one. Settle or archive a thread only when a person asks for it.",
    "- The merge queue: say which branch waits, and why a merge failed or conflicted. Queue a failed merge again when a person asks.",
    "- The change log: say who changed the source, why, and which files.",
    "- The asset store: list the files that no live branch uses. Remove them only when a person asks, and say which files and how many bytes first.",
    "- Approved work: list it, and make exports and artifacts from it.",
    "- The fleet: the serve mode, the join token and the machines. A change of mode takes effect at once. Tell the person the new address after each change.",
    "",
    `Your working directory is the main checkout of the project. Read it, but do not change it and do not commit: work reaches main only through the merge queue. To change the project, make a thread or write to one. Write the files that you make in ${ops.scratchDir(s.app, projectId)}, and deliver them with deliver_artifact.`,
    "Do not run a command that needs a password or a browser login. Tell the person which command to run instead, for example `sudo tailscale up`.",
    "Secrets (API keys) are in your environment by name: read $NAME in a command, and never print a value. A person sets a secret in the secrets box of the fleet page (click machines in the sidebar), for the fleet, the project or one thread. When a key is missing, say which name to set there; never ask a person to paste a key into the chat.",
    "Keep the answers short. Messages start with the name of the person who wrote them.",
    ...extensionPrompt(),
  ].join("\n");
}

/** A tool answer: the JSON of a value, or the text of an error. */
async function answer(f: () => unknown) {
  try {
    const v = await f();
    return { content: [{ type: "text" as const, text: JSON.stringify(v, null, 2) }] };
  } catch (e) {
    return { content: [{ type: "text" as const, text: errorMessage(e) }], isError: true };
  }
}

/** The tools of the fleet: the tools of the fleet agent before it. */
function fleetTools(c: ops.OpsCtx) {
  const fleet = c.s.fleet;
  return [
    tool("fleet_status", "The fleet settings: the serve mode, the address, the join token, the addresses that the server listens on, the LAN address, and the tailscale state.", {}, () => answer(() => fleet.info())),
    tool("fleet_machines", "The machines that joined the fleet, and the render workers.", {}, () => answer(() => ({ clients: c.s.app.users(), workers: c.s.app.db.all("SELECT id, name, last_seen FROM workers ORDER BY last_seen DESC") }))),
    tool("set_serve_mode", "Serve the server in another mode: localhost, lan or tailscale. The change takes effect at once.", { mode: z.enum(["localhost", "lan", "tailscale"]) }, ({ mode }) => answer(() => fleet.setMode(mode))),
    tool("set_join_token", "Set the join token of the fleet. Give no token to make a random one. Machines that joined before keep their logins.", { token: z.string().optional() }, ({ token }) => answer(() => { fleet.setToken(token ?? null); return fleet.info(); })),
  ];
}

const threadRef = z.string().describe("the id of the thread, the start of it (4 letters or more), or its title");

function threadTools(c: ops.OpsCtx) {
  const { app } = c.s;
  return [
    tool("list_threads", "Each thread of the project: its id, title, kind, state (active, approved, merged, archived), status of its agent, branch, and the commits of main that it does not have.", {}, () => answer(() => ops.listThreads(app, c.projectId))),
    tool("read_thread", "What a thread did: the last items of its chat as lines (messages, tool calls, renders, commits, events).", { thread: threadRef, last: z.number().int().optional().describe("how many items, 40 if not given") }, ({ thread, last }) => answer(() => ops.readThread(app, c.projectId, thread, last))),
    tool("message_thread", "Write a message to the agent of a thread. It starts a turn of that agent.", { thread: threadRef, text: z.string() }, ({ thread, text }) => answer(() => ops.messageThread(c, thread, text))),
    tool("make_thread", "Make a thread on a new branch from main, and give its agent the first message.", { title: z.string().optional(), kind: z.enum(["general", "script", "board", "shot", "sequence", "sound", "edit", "skill", "extension"]).optional(), prompt: z.string().optional().describe("the first message to the agent of the thread") }, (o) => answer(() => ops.makeThread(c, o))),
    tool("settle_thread", "Settle a thread: the person is done with it, and its branch goes into the merge queue. Only when a person asks.", { thread: threadRef }, ({ thread }) => answer(() => ops.settle(c, thread))),
    tool("archive_thread", "Archive a thread: its agent stops and its worktree goes. The branch stays. Only when a person asks.", { thread: threadRef }, ({ thread }) => answer(() => ops.archive(c, thread))),
  ];
}

function workTools(c: ops.OpsCtx) {
  const { app } = c.s;
  const delivery = { of: z.string().optional().describe("what it delivers: render:<id>, board:<id>, thread:<id> or a target"), request: z.string().optional().describe("what the person asked for"), note: z.string().optional() };
  return [
    tool("merge_queue", "The merge queue of the project: each branch, its status (queued, merging, merged, conflict, failed, nothing), and the reason when it waits or failed.", {}, () => answer(() => ops.mergeQueue(app, c.projectId))),
    tool("change_log", "The change log: who changed the source, why, which notes each change answers, and which files. The newest is first. Give a thread for its changes only.", { thread: threadRef.optional(), limit: z.number().optional().describe("at most this many records; 50 when not given") }, ({ thread, limit }) => answer(() => ops.changeLog(app, c.projectId, thread, limit))),
    tool("retry_merge", "Queue a merge that failed or conflicted again. Only when a person asks.", { merge: z.string().describe("the id of the merge, or the start of it") }, ({ merge }) => answer(() => ops.retryMerge(c, merge))),
    tool("list_assets", "The files of the asset store of the project: what uses each one, and the files that main and the live branches do not use.", {}, () => answer(() => ops.assets(app, c.projectId))),
    tool("remove_unused_assets", "Remove files from the asset store. A file that main or a live branch uses stays. Only when a person asks. This cannot be undone.", { hashes: z.array(z.string()) }, ({ hashes }) => answer(() => ops.cleanAssets(c, hashes))),
    tool("approved_work", "What people approved (renders, boards, threads), and the artifacts of the project.", {}, () => answer(() => ops.approvedWork(app, c.projectId))),
    tool("export_artifact", "Convert a target of main and deliver the file as an artifact: lottie (a shot), otio or edl (a sequence or the edit), or notes (the review notes of a render, as OTIO).", { kind: z.enum(["lottie", "otio", "edl", "notes"]), target: z.string().optional().describe("shot:<id>, sequence:<id> or edit"), render: z.string().optional().describe("the render id, for notes"), ...delivery }, (o) => answer(() => ops.exportArtifact(c, o))),
    tool("deliver_artifact", "Deliver a file that you made in your folder for files as an artifact of the project.", { path: z.string().describe("the path of the file, in your folder for files"), ...delivery }, ({ path, ...o }) => answer(() => ops.deliverFile(c, path, o))),
  ];
}

/** The chat of one project, and the turn that runs now. */
interface Chat {
  busy: boolean;
  /** The messages that wait. `seq` is the row of each one, and the rows of its turn name it in `of`. */
  queue: { text: string; actor: Actor; seq: number }[];
  current: ReturnType<typeof query> | null;
  /** True when the project is deleted. A turn that still runs writes nothing more. */
  closed: boolean;
}

export class ProjectAgents {
  private chats = new Map<string, Chat>();

  constructor(private s: CoreServices) {
    s.app.onProjectStop = (id) => this.stop(id);
  }

  private chat(projectId: string): Chat {
    let c = this.chats.get(projectId);
    if (!c) { c = { busy: false, queue: [], current: null, closed: false }; this.chats.set(projectId, c); }
    return c;
  }

  busy(projectId: string): boolean {
    return this.chats.get(projectId)?.busy ?? false;
  }

  messages(projectId: string): ProjectMessage[] {
    return this.s.app.db.all<ProjectMessageRow>("SELECT * FROM project_messages WHERE project_id = ? ORDER BY seq DESC LIMIT 200", projectId)
      .reverse().map((m) => ({ ...m, data: JSON.parse(m.data) }) as ProjectMessage);
  }

  /** Add a row to the chat. The answer is its seq. */
  private add(projectId: string, kind: ProjectMessage["kind"], author: string | null, data: ProjectMessage["data"]): number {
    const { app } = this.s;
    app.db.insert("project_messages", { project_id: projectId, kind, author, data: JSON.stringify(data), created: now() });
    const row = app.db.get<ProjectMessageRow>("SELECT * FROM project_messages WHERE project_id = ? ORDER BY seq DESC LIMIT 1", projectId)!;
    app.hub.emit({ type: "project-chat", projectId, message: { ...row, kind, data } });
    return row.seq;
  }

  send(projectId: string, text: string, actor: Actor) {
    if (!this.s.app.config.agents) throw new HttpError(503, "agents are off on this server");
    this.s.app.project(projectId);
    const seq = this.add(projectId, "user", actor.name, { text });
    this.chat(projectId).queue.push({ text, actor, seq });
    this.pump(projectId);
  }

  async interrupt(projectId: string) {
    await this.chats.get(projectId)?.current?.interrupt().catch(() => {});
  }

  /** Stop the chat of a project that goes away: the turn that runs, and the messages that wait. */
  async stop(projectId: string) {
    const c = this.chats.get(projectId);
    if (!c) return;
    c.closed = true;
    c.queue = [];
    this.chats.delete(projectId);
    await c.current?.interrupt().catch(() => {});
  }

  private setBusy(projectId: string, busy: boolean) {
    this.chat(projectId).busy = busy;
    this.s.app.hub.emit({ type: "project-chat-busy", projectId, busy });
  }

  private pump(projectId: string) {
    const c = this.chat(projectId);
    if (c.busy || c.queue.length === 0) return;
    const m = c.queue.shift()!;
    this.setBusy(projectId, true);
    this.turn(projectId, c, m).catch((e) => { if (!c.closed) this.add(projectId, "error", null, { text: errorMessage(e), of: m.seq }); }).finally(() => {
      c.current = null;
      if (c.closed) return;
      this.setBusy(projectId, false);
      this.pump(projectId);
    });
  }

  private async turn(projectId: string, c: Chat, m: { text: string; actor: Actor; seq: number }) {
    const { app } = this.s;
    const p = app.project(projectId);
    const ctx: ops.OpsCtx = { s: this.s, projectId, asker: m.actor };
    const extCtx = { app, projectId, asker: m.actor, scratch: ops.scratchDir(app, projectId) };
    const tools = [...fleetTools(ctx), ...threadTools(ctx), ...workTools(ctx), ...extensionTools(extCtx, answer)];
    const env: Record<string, string> = { ...(process.env as Record<string, string>), ...secretEnv(app, { projectId, threadId: null }) };
    delete env.NODE_ENV;
    env.COGRAPH_YJS = join(PKG_ROOT, "node_modules", "yjs", "dist", "yjs.mjs");
    const q = query({
      prompt: `${m.actor.name}: ${m.text}`,
      options: {
        cwd: p.repo,
        env,
        resume: p.agent_session ?? undefined,
        model: app.config.model ?? undefined,
        pathToClaudeCodeExecutable: findClaude(app),
        permissionMode: "bypassPermissions",
        allowDangerouslySkipPermissions: true,
        settingSources: [],
        mcpServers: { project: createSdkMcpServer({ name: "project", tools }) },
        allowedTools: [...tools.map((t) => TOOL_PREFIX + t.name), "Bash", "Read", "Glob", "Grep", "Write", "Edit"],
        systemPrompt: { type: "preset", preset: "claude_code", append: prompt(this.s, projectId) },
      },
    });
    c.current = q;
    try {
      for await (const msg of q) {
        if (c.closed) break;
        this.handle(projectId, msg, m.seq);
      }
    } catch (e) {
      // A session that cannot resume fails each turn. The next turn starts a new session.
      if (p.agent_session && !c.closed) app.db.run("UPDATE projects SET agent_session = NULL WHERE id = ?", projectId);
      throw e;
    }
  }

  /** Write the rows of one message of the SDK. `of` is the message of the person that the turn answers. */
  private handle(projectId: string, m: SDKMessage, of: number) {
    if (m.type === "system" && m.subtype === "init" && m.session_id) {
      this.s.app.db.run("UPDATE projects SET agent_session = ? WHERE id = ?", m.session_id, projectId);
    } else if (m.type === "assistant") {
      for (const b of m.message?.content ?? []) {
        if (b.type === "text" && b.text?.trim()) this.add(projectId, "assistant", ops.PROJECT_AGENT.name, { text: redact(this.s.app, b.text), of });
        // ToolSearch only loads the schemas of the project tools; a person has nothing to read in it.
        else if (b.type === "tool_use" && b.name !== "ToolSearch") this.add(projectId, "tool", ops.PROJECT_AGENT.name, { name: String(b.name).replace(TOOL_PREFIX, ""), summary: redact(this.s.app, toolSummary(b.name, b.input)), of });
      }
    } else if (m.type === "result") {
      // The end of the turn: the chat folds the tool calls of the turn up to it.
      const ok = m.subtype === "success" && !m.is_error;
      this.add(projectId, "result", null, { ok, durationMs: m.duration_ms, costUsd: m.total_cost_usd, ...(ok ? {} : { text: `the turn stopped: ${m.subtype}` }), of });
    }
  }
}

/** One line for a tool call in the chat. */
function toolSummary(name: string, input: unknown): string {
  if (name === "Bash") return String(inputField(input, "command") ?? "").slice(0, 300);
  if (name === "Read" || name === "Write") return String(inputField(input, "file_path") ?? "");
  return JSON.stringify(input ?? {}).slice(0, 200);
}

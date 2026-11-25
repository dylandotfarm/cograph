/**
 * The fleet chat: an agent that sets up the fleet when a person asks in words,
 * for example "serve this on tailscale".
 *
 * The agent has tools for the fleet settings (the serve mode and the join
 * token) and the shell of the server machine, to look at tailscale and the
 * network. Each message takes one turn; the next message waits for it.
 */
import { query, tool, createSdkMcpServer, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { execFileSync } from "node:child_process";
import { z } from "zod";
import type { App, Actor } from "./app.js";
import { HttpError } from "./app.js";
import { now } from "./db.js";
import type { Fleet } from "./fleet.js";

const PROMPT = [
  "# cograph fleet",
  "",
  "You set up the fleet of a cograph server. cograph is a tool for motion-graphics work with agents. The fleet is the machines that work on its projects: browsers, terminals and render workers. A machine joins with the join token; the server then names it by its host name.",
  "",
  "The server is served in one of three modes:",
  "- localhost: only this machine can connect.",
  "- lan: each machine on the local network can connect (the server listens on 0.0.0.0).",
  "- tailscale: each machine on the tailnet of this machine can connect, and no other machine.",
  "",
  "Use the fleet tools to read and change the settings. Use the shell to look at the machine, for example `tailscale status`, when a change fails.",
  "A change of mode takes effect at once. When it moves the server off an address, a person who connects on that address loses the connection. Tell the person the new address after each change.",
  "Do not run a command that needs a password or a browser login. Tell the person which command to run instead, for example `sudo tailscale up`.",
  "Keep the answers short. Messages start with the name of the person who wrote them.",
].join("\n");

export class FleetChat {
  busy = false;
  private queue: { text: string; author: string }[] = [];
  private current: ReturnType<typeof query> | null = null;

  constructor(private app: App, private fleet: Fleet) {}

  messages(): any[] {
    return this.app.db.all("SELECT * FROM fleet_messages ORDER BY seq DESC LIMIT 200").reverse().map((m) => ({ ...m, data: JSON.parse(m.data) }));
  }

  private add(kind: string, author: string | null, data: Record<string, unknown>) {
    this.app.db.insert("fleet_messages", { kind, author, data: JSON.stringify(data), created: now() });
    const row = this.app.db.get("SELECT * FROM fleet_messages ORDER BY seq DESC LIMIT 1")!;
    this.app.hub.emit({ type: "fleet-chat", message: { ...row, data } });
  }

  send(text: string, actor: Actor) {
    if (!this.app.config.agents) throw new HttpError(503, "agents are off on this server");
    this.add("user", actor.name, { text });
    this.queue.push({ text, author: actor.name });
    this.pump();
  }

  async interrupt() {
    await this.current?.interrupt().catch(() => {});
  }

  private setBusy(b: boolean) {
    this.busy = b;
    this.app.hub.emit({ type: "fleet-chat-busy", busy: b });
  }

  private pump() {
    if (this.busy || this.queue.length === 0) return;
    const m = this.queue.shift()!;
    this.setBusy(true);
    this.turn(m).catch((e) => this.add("error", null, { text: String(e?.message ?? e) })).finally(() => {
      this.current = null;
      this.setBusy(false);
      this.pump();
    });
  }

  private tools() {
    const fleet = this.fleet;
    const out = (v: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(v, null, 2) }] });
    const fail = (e: any) => ({ content: [{ type: "text" as const, text: String(e?.message ?? e) }], isError: true });
    return createSdkMcpServer({
      name: "fleet",
      tools: [
        tool("fleet_status", "The fleet settings: the serve mode, the address, the join token, the addresses that the server listens on, the LAN address, and the tailscale state.", {}, async () => {
          try { return out(await fleet.info()); } catch (e) { return fail(e); }
        }),
        tool("set_serve_mode", "Serve the server in another mode: localhost, lan or tailscale. The change takes effect at once.", { mode: z.enum(["localhost", "lan", "tailscale"]) }, async ({ mode }) => {
          try { return out(await fleet.setMode(mode)); } catch (e) { return fail(e); }
        }),
        tool("set_join_token", "Set the join token of the fleet. Give no token to make a random one. Machines that joined before keep their logins.", { token: z.string().optional() }, async ({ token }) => {
          try { fleet.setToken(token ?? null); return out(await fleet.info()); } catch (e) { return fail(e); }
        }),
      ],
    });
  }

  private async turn(m: { text: string; author: string }) {
    let claude: string | undefined = this.app.config.claudePath ?? undefined;
    if (!claude) { try { claude = execFileSync("which", ["claude"], { encoding: "utf8" }).trim() || undefined; } catch { /* the bundled one */ } }
    const env: Record<string, string> = { ...(process.env as Record<string, string>) };
    delete env.NODE_ENV;
    const q = query({
      prompt: `${m.author}: ${m.text}`,
      options: {
        cwd: this.app.config.home,
        env,
        resume: this.app.db.setting("fleet_session") ?? undefined,
        model: this.app.config.model ?? undefined,
        pathToClaudeCodeExecutable: claude,
        permissionMode: "bypassPermissions",
        allowDangerouslySkipPermissions: true,
        settingSources: [],
        mcpServers: { fleet: this.tools() },
        allowedTools: ["mcp__fleet__fleet_status", "mcp__fleet__set_serve_mode", "mcp__fleet__set_join_token", "Bash", "Read"],
        systemPrompt: { type: "preset", preset: "claude_code", append: PROMPT },
      },
    });
    this.current = q;
    for await (const msg of q) this.handle(msg);
  }

  private handle(m: SDKMessage) {
    if (m.type === "system" && (m as any).subtype === "init" && (m as any).session_id) {
      this.app.db.setSetting("fleet_session", (m as any).session_id);
    } else if (m.type === "assistant") {
      for (const b of (m as any).message?.content ?? []) {
        if (b.type === "text" && b.text?.trim()) this.add("assistant", "fleet agent", { text: b.text });
        else if (b.type === "tool_use") this.add("tool", "fleet agent", { name: String(b.name).replace(/^mcp__fleet__/, ""), summary: b.name === "Bash" ? String(b.input?.command ?? "").slice(0, 300) : JSON.stringify(b.input ?? {}).slice(0, 200) });
      }
    } else if (m.type === "result" && (m as any).subtype !== "success") {
      this.add("error", null, { text: `the turn stopped: ${(m as any).subtype}` });
    }
  }
}

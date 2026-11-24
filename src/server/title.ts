/**
 * The title of a new thread. A thread starts with no title; a small model
 * names it from the first message, as covey does.
 */
import { query } from "@anthropic-ai/claude-agent-sdk";
import { execFileSync } from "node:child_process";
import type { App } from "./app.js";

export const UNTITLED = "new thread";

/** A title from the first words, for a server with no agents and for a model that fails. */
export function plainTitle(text: string): string {
  const words = text.replace(/\s+/g, " ").trim().split(" ").slice(0, 8).join(" ");
  return (words.length > 60 ? words.slice(0, 59) + "…" : words) || UNTITLED;
}

export async function nameThread(app: App, threadId: string, firstMessage: string): Promise<void> {
  let title = plainTitle(firstMessage);
  if (app.config.agents) {
    try {
      let claude: string | undefined = app.config.claudePath ?? undefined;
      if (!claude) { try { claude = execFileSync("which", ["claude"], { encoding: "utf8" }).trim() || undefined; } catch { /* the bundled one */ } }
      const q = query({
        prompt: `Write a title for a work thread in a motion-graphics studio tool. The first message of the thread is below. The title names the task in 2 to 6 words, in sentence case, with no quotes and no full stop. Answer with the title only.\n\n<message>\n${firstMessage.slice(0, 4000)}\n</message>`,
        options: { model: "claude-haiku-4-5-20251001", maxTurns: 1, allowedTools: [], settingSources: [], pathToClaudeCodeExecutable: claude },
      });
      for await (const m of q) {
        if (m.type === "result" && (m as any).subtype === "success") {
          const t = String((m as any).result ?? "").split("\n")[0].replace(/^["'#\s]+|["'.\s]+$/g, "").slice(0, 80);
          if (t) title = t;
        }
      }
    } catch (e) {
      console.error("thread title:", e);
    }
  }
  const t = app.db.get("SELECT title FROM threads WHERE id = ?", threadId);
  // A person may have renamed it while the model ran.
  if (t && t.title === UNTITLED) app.updateThread(threadId, { title });
}

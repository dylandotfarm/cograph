/**
 * The summaries of the chat. When a turn ends, a small model writes what the
 * agent did in a few words, and what each card is that the agent put in the
 * space. When agents start more turns after the turn of a person, the model
 * writes what the group of turns did. When a person adds files one after the
 * other, the model writes what the files are. The chat shows these words on
 * the rows that it folds.
 */
import { query } from "@anthropic-ai/claude-agent-sdk";
import { tmpdir } from "node:os";
import * as z from "zod/mini";
import type { App } from "./app.js";
import { findClaude } from "./claude.js";
import type { Item } from "../api/types.js";
import { parseImportReason } from "../api/imports.js";
import { groupTurns, importPaths, importsCount, outputsOf, outputTitle, rowsOf, type Group, type Imports, type Turn } from "../api/turns.js";

/** A small model, because each turn of each thread asks it. */
export const SUMMARY_MODEL = "claude-haiku-4-5-20251001";

/** The maximum length of a digest, in characters. */
const DIGEST_MAX = 12000;

const cut = (s: string, n: number) => {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > n ? one.slice(0, n - 1) + "…" : one;
};

/** One line of the digest for an item of a turn. An output gets its number, [O1] and on. */
function digestLine(it: Item, outputs: Item[]): string | null {
  switch (it.kind) {
    case "assistant": return `${it.data.parent ? "  subagent said" : "said"}: ${cut(it.data.text, 500)}`;
    case "tool": return `${it.data.parent ? "  subagent " : ""}${it.data.name}: ${cut(it.data.summary, 160)}${it.data.status === "error" ? " (failed)" : ""}`;
    case "change": return `committed: ${cut(it.data.reason, 200)} (${it.data.files.length} files)`;
    case "render": return `rendered ${it.data.draft ? "a draft of" : `v${it.data.version} of`} ${it.data.target}`;
    case "event": {
      const n = outputs.indexOf(it);
      return n >= 0 ? `[O${n + 1}] put "${outputTitle(it)}" in the space` : cut(it.data.text, 200);
    }
    case "error": return `error: ${cut(it.data.text, 200)}`;
    case "user": return `${it.author} wrote during the turn: ${cut(it.data.text, 500)}`;
    default: return null;
  }
}

/**
 * The turn in words, for the model. A long turn loses lines from its middle,
 * but never the request, an output or the reply.
 */
export function turnDigest(t: Turn): { text: string; outputs: Item[] } {
  const outputs = outputsOf(t);
  const head = t.start?.kind === "user" ? `Request from ${t.start.author}: ${cut(t.start.data.text, 1500)}` : "No request.";
  const lines = t.body.map((it) => ({ text: digestLine(it, outputs), keep: outputs.includes(it) })).filter((l): l is { text: string; keep: boolean } => !!l.text);
  // Each line of the body is "- " and the text and a newline.
  let size = lines.reduce((n, l) => n + l.text.length + 3, head.length);
  // Take lines out from the middle until the digest is short enough.
  let mid = Math.floor(lines.length / 2);
  let dropped = 0;
  while (size > DIGEST_MAX && mid < lines.length) {
    if (lines[mid].keep) { mid++; continue; }
    size -= lines[mid].text.length + 3;
    lines.splice(mid, 1);
    dropped++;
    if (mid >= lines.length) mid = Math.floor(lines.length / 2);
  }
  const body = lines.map((l) => `- ${l.text}`);
  if (dropped) body.splice(Math.floor(body.length / 2), 0, `- … ${dropped} steps left out`);
  return { text: [head, "", "What the agent did:", ...body].join("\n"), outputs };
}

const Answer = z.object({ turn: z.string(), outputs: z.optional(z.array(z.string())) });

/** The JSON object in the answer of the model, or null. */
export function parseAnswer(text: string): { turn: string; outputs: string[] } | null {
  const m = /\{[\s\S]*\}/.exec(text);
  if (!m) return null;
  let data: unknown;
  try { data = JSON.parse(m[0]); } catch { return null; }
  const r = Answer.safeParse(data);
  if (!r.success || !r.data.turn.trim()) return null;
  const clean = (s: string) => cut(s, 120).replace(/^["'\s]+|["'.\s]+$/g, "");
  return { turn: clean(r.data.turn), outputs: (r.data.outputs ?? []).map(clean) };
}

const TURN_PROMPT = `You write the labels of a chat panel in a motion-graphics studio tool. Below is one turn of an AI agent: the request, and then what the agent did.

Answer with one JSON object and nothing else: {"turn": "...", "outputs": ["...", ...]}
- "turn": what the agent did in the turn, in 4 to 12 words, in lower case, in the past tense, with no full stop. Name the result, not the tools. Example: "rendered 100 frames and retimed the main segment".
- "outputs": one string for each output [O1], [O2] and on, in order. Each one says what the output is, in 2 to 8 words, in lower case. Example: "agent's rework of the logo". When there are no outputs, give [].`;

const GROUP_PROMPT = `You write the labels of a chat panel in a motion-graphics studio tool. Below are the turns of AI agents that followed one request of a person, each with a short summary.

Answer with one JSON object and nothing else: {"turn": "..."}
- "turn": what all of the turns did together, in 4 to 14 words, in lower case, in the past tense, with no full stop. Example: "built the logo shot, fixed the notes of the reviewer and rendered v3".`;

const IMPORTS_PROMPT = `You write the labels of a chat panel in a motion-graphics studio tool. Below are the files that a person added to the project, one after the other: the name of each file and its path in the project.

The plain line at the top counts the files. Write a better line when the names, folders or extensions say more; else give the plain line back.

Answer with one JSON object and nothing else: {"turn": "..."}
- "turn": what the person added, in 3 to 12 words, in lower case, with no full stop. Start with "added". Do not name the person. Example: "added 2 storyboard frames and a reference video".`;

/** Ask the small model. Null when it fails. */
async function ask(app: App, prompt: string): Promise<string | null> {
  try {
    const q = query({
      prompt,
      // No transcript for a summary, and no session in the directory of the server.
      options: { model: SUMMARY_MODEL, maxTurns: 1, allowedTools: [], settingSources: [], cwd: tmpdir(), persistSession: false, pathToClaudeCodeExecutable: findClaude(app) },
    });
    let out: string | null = null;
    for await (const m of q) {
      if (m.type !== "result") continue;
      if (m.subtype === "success") out = String(m.result ?? "");
      else console.error(`summary: the model ended with ${m.subtype}`);
    }
    return out;
  } catch (e) {
    console.error("summary:", e);
    return null;
  }
}

/** Write the summary of the turn that the item `endId` ended, and the label of each of its outputs. Then the summary of its group. */
export async function summarizeTurn(app: App, threadId: string, endId: string): Promise<void> {
  if (!app.config.agents) return;
  const rows = rowsOf(app.items(threadId));
  const turns = rows.flatMap((r) => (r.kind === "group" ? groupTurns(r) : r.kind === "turn" ? [r] : []));
  const t = turns.find((x) => x.end?.id === endId);
  if (!t) return;
  const d = turnDigest(t);
  const a = parseAnswer(await ask(app, `${TURN_PROMPT}\n\n<turn>\n${d.text}\n</turn>`) ?? "");
  if (!a) { console.error(`summary: no summary for the turn ${t.key}`); return; }
  app.updateItem(endId, { summary: a.turn });
  for (const [i, it] of d.outputs.entries()) if (a.outputs[i]) app.updateItem(it.id, { label: a.outputs[i] });
  const g = rows.find((r): r is Group => r.kind === "group" && groupTurns(r).includes(t));
  if (g) await summarizeGroup(app, threadId, g, endId, a.turn);
}

/** Write the summary of a group of turns on the end of its last turn. `last` is the summary of that turn, which the item does not hold yet. */
async function summarizeGroup(app: App, threadId: string, g: Group, endId: string, last: string): Promise<void> {
  const turns = groupTurns(g);
  const lines = turns.map((t, i) => {
    const who = t.start?.author ?? "?";
    const said = t.end?.id === endId ? last : t.end?.kind === "result" ? t.end.data.summary : undefined;
    const request = t.start?.kind === "user" ? cut(t.start.data.text, i === 0 ? 800 : 300) : "";
    return `${i + 1}. started by ${who}: ${request}\n   summary: ${said ?? "(none)"}`;
  });
  const a = parseAnswer(await ask(app, `${GROUP_PROMPT}\n\n<turns>\n${lines.join("\n")}\n</turns>`) ?? "");
  if (!a) { console.error(`summary: no summary for the group ${g.key}`); return; }
  // A newer turn of the group can end while the model runs. Its summary of the group is the one to keep.
  const lastEnd = groupTurns(rowsOf(app.items(threadId)).find((r): r is Group => r.kind === "group" && r.key === g.key) ?? g).at(-1)?.end;
  if (lastEnd && lastEnd.id !== endId) return;
  app.updateItem(endId, { groupSummary: a.turn, groupKey: g.key, groupTurns: turns.length });
}

/** The files of a row of imports in words, for the model. A long run keeps its first 60 files. */
export function importsDigest(r: Imports): string {
  const paths = importPaths(r);
  const lines = r.items.slice(0, 60).map((it, i) => `- ${cut((it.kind === "change" && parseImportReason(it.data.reason)?.name) || "?", 120)} → ${paths[i] ?? "?"}`);
  if (r.items.length > 60) lines.push(`- … and ${r.items.length - 60} more files`);
  return [`Plain line: ${importsCount(r)}`, "", ...lines].join("\n");
}

/** The time to wait after an import for the next one, before the model writes the line of the run. */
const IMPORTS_WAIT_MS = 3000;
const importTimers = new Map<string, NodeJS.Timeout>();

/** Write the line of the run of imports that ends the thread, when no import follows for a moment. */
export function scheduleImportsSummary(app: App, threadId: string) {
  if (!app.config.agents) return;
  clearTimeout(importTimers.get(threadId));
  const timer = setTimeout(() => {
    importTimers.delete(threadId);
    summarizeImports(app, threadId).catch((e) => console.error("imports summary:", e));
  }, IMPORTS_WAIT_MS);
  // A timer that waits for the model does not keep the server alive.
  timer.unref();
  importTimers.set(threadId, timer);
}

/** Write the line of the last run of imports of the thread, on its last import. */
async function summarizeImports(app: App, threadId: string): Promise<void> {
  const r = rowsOf(app.items(threadId)).findLast((x): x is Imports => x.kind === "imports");
  const last = r?.items.at(-1);
  if (!r || !last || (last.kind === "change" && last.data.runSize === r.items.length)) return;
  const a = parseAnswer(await ask(app, `${IMPORTS_PROMPT}\n\n<files>\n${importsDigest(r)}\n</files>`) ?? "");
  if (!a) { console.error(`summary: no summary for the imports ${r.key}`); return; }
  app.updateItem(last.id, { runSummary: a.turn, runSize: r.items.length });
}

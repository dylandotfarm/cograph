/**
 * The automated reviewer: the prompt that it gets for a full render, the
 * session that runs it, and the verdict that it gives.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { createCanvas } from "@napi-rs/canvas";
import type { App } from "./app.js";
import type { NoteRow, RenderRow, ThreadRow } from "./db.js";
import type { Change, Checks } from "../api/types.js";
import { git } from "./git.js";
import { changesForRange } from "./changes.js";
import { renderDir } from "./renders.js";
import { loadProject } from "../node/load.js";
import { sceneShot, renderShotFrame } from "../format/render.js";
import { parseTarget, type BoardFrame, type Project, type Shot } from "../format/types.js";
import { findClaude, imageBlock, type UserContent } from "./claude.js";
import { stillEnv } from "./canvas.js";

/** What the reviewer reads about a render, besides its pictures. */
interface ReviewFacts {
  project: Project;
  shot: Shot | null;
  boardFrame: BoardFrame | null | undefined;
  checks: Partial<Checks>;
  stat: string;
  patch: string;
  changes: Change[];
  openNotes: { note: NoteRow; replies: Pick<NoteRow, "author" | "text">[] }[];
  commitCount: number;
  /** The commits of the thread that have no Cograph-Change trailer. */
  withoutTrailer: string[];
}

async function reviewFacts(app: App, r: RenderRow, t: ThreadRow): Promise<ReviewFacts> {
  const { project } = loadProject(existsSync(t.worktree) ? t.worktree : app.project(t.project_id).repo);
  const target = parseTarget(r.target);
  const shot = target?.kind === "shot" ? project.shots[target.id] : null;
  const boardFrame = shot?.board ? project.boards[shot.board.board]?.frameMap[shot.board.frame] : null;
  const repo = app.project(t.project_id).repo;
  // A full render always has a commit.
  const head = r.commit_sha!;
  const stat = (await git(repo, ["diff", "--stat", `${t.base}..${head}`])).stdout.trim();
  const patch = (await git(repo, ["diff", `${t.base}..${head}`, "--", "*.json", "*.md"])).stdout;
  const changes = await changesForRange(app, t.project_id, repo, t.base, head);
  const openNotes = app.db.all<NoteRow>("SELECT * FROM notes WHERE thread_id = ? AND status IN ('open','sent') AND parent_id IS NULL", t.id).map((note) => ({
    note, replies: app.db.all<Pick<NoteRow, "author" | "text">>("SELECT author, text FROM notes WHERE parent_id = ? ORDER BY created", note.id),
  }));
  const commitCount = Number((await git(repo, ["rev-list", "--count", `${t.base}..${head}`])).stdout.trim() || 0);
  const withoutTrailer = (await git(repo, ["log", "--format=%H%x09%s%x09%(trailers:key=Cograph-Change,valueonly)", `${t.base}..${head}`])).stdout
    .split("\n").filter(Boolean).map((l) => l.split("\t")).filter((p) => !p[2]?.trim()).map((p) => `${p[0].slice(0, 8)} ${p[1]}`);
  return { project, shot, boardFrame, checks: JSON.parse(r.checks ?? "{}"), stat, patch, changes, openNotes, commitCount, withoutTrailer };
}

function reviewerText(r: RenderRow, t: ThreadRow, f: ReviewFacts, dir: string): string {
  const { shot, boardFrame, checks } = f;
  return [
    `You are the automated reviewer of cograph, a motion-graphics system. Review render v${r.version} of ${r.target} from the thread "${t.title}".`,
    "A person reviews after you. Your job: catch real problems before the person spends time. Look at the contact sheet (twelve frames across the render) and compare it with the brief, the board frame and the open notes.",
    "Ask for changes only for real problems: a broken or missing element, text that is cut off or not readable, a clear mismatch with the brief or the board, a failed check, an open note that the change did not answer, or an agent commit without a Cograph-Change trailer. A matter of taste is not a reason to ask for changes.",
    "Judge the thread against its own task. Do not ask for work outside the task (for example changes to other shots); mention it in the summary instead. A note that the agent answered with a reply is answered: ask again only if the reply is wrong.",
    "",
    `## Brief\n${(f.project.brief ?? "(none)").slice(0, 3000)}`,
    shot ? `## Shot\n${shot.name ?? shot.id}: ${shot.description ?? ""} (${shot.duration} frames)` : "",
    boardFrame ? `## Board frame ${boardFrame.id}\n${boardFrame.description ?? ""}\nMotion: ${boardFrame.motion ?? ""}\nSound: ${boardFrame.sound ?? ""}` : "",
    `## Automated checks: ${checks.status}\n${(checks.checks ?? []).map((c) => `- ${c.title}: ${c.status}, ${c.detail}`).join("\n")}`,
    `## Change log\n${f.changes.map((c) => `- ${c.author}: ${c.reason}${c.note_id ? ` (answers note ${String(c.note_id).slice(0, 8)})` : ""}`).join("\n") || "(no records)"}`,
    f.withoutTrailer.length ? `## Commits without a Cograph-Change trailer\n${f.withoutTrailer.join("\n")}` : `## Trailers\nAll ${f.commitCount} commits of the thread have a Cograph-Change trailer.`,
    `## Task of the thread\n${t.title}`,
    `## Open notes\n${f.openNotes.map(({ note: n, replies }) => [`- [${n.id.slice(0, 8)}] ${n.frame_in !== null ? `frame ${n.frame_in}` : ""} ${n.author}: ${n.text}`, ...replies.map((x) => `  reply by ${x.author}: ${x.text}`)].join("\n")).join("\n") || "(none)"}`,
    `## Diff stat\n${f.stat.slice(0, 3000)}`,
    `## Diff of the source (cut to 20000 characters)\n${f.patch.slice(0, 20000)}`,
    "",
    `The full frames are JPEG files in ${join(dir, "frames")} (frame N is ${"NNNNN"}.jpg with five digits). Read a few more frames if the contact sheet does not show enough.`,
    "",
    "End your answer with one fenced json block, and nothing after it:",
    "```json",
    '{"decision": "approve" | "changes", "summary": "two or three sentences", "notes": [{"frame": 12, "frameOut": 20, "text": "what is wrong and what to do", "box": [x, y, w, h]}]}',
    "```",
    "`box` is optional, in coordinates from 0 to 1 of the frame. Give at most six notes.",
  ].filter(Boolean).join("\n");
}

/** The message to the reviewer: the text, the contact sheet, and a still of the board frame of the shot. */
export async function reviewerContent(app: App, r: RenderRow, t: ThreadRow): Promise<UserContent> {
  const dir = renderDir(app, r.id);
  const f = await reviewFacts(app, r, t);
  const content: UserContent = [{ type: "text", text: reviewerText(r, t, f, dir) }];
  const contact = join(dir, "contact.png");
  if (existsSync(contact)) content.push(imageBlock("image/png", readFileSync(contact)));
  if (f.boardFrame?.scene) {
    const pf = f.project.project;
    const w = 960, h = Math.round((pf.height * w) / pf.width);
    const c = createCanvas(w, h);
    renderShotFrame(c.getContext("2d"), { project: pf, shot: sceneShot(f.boardFrame), frame: f.boardFrame.scene.frame ?? 0, env: stillEnv, scale: w / pf.width });
    content.push({ type: "text", text: `The board frame ${f.boardFrame.id} as drawn by the board:` });
    content.push(imageBlock("image/png", c.toBuffer("image/png")));
  }
  return content;
}

/** Run the reviewer on a message, with tools that only read. Returns its last text. */
export async function askReviewer(app: App, content: UserContent, cwd: string, dir: string): Promise<string> {
  async function* prompt(): AsyncGenerator<SDKUserMessage> {
    yield { type: "user", message: { role: "user", content }, parent_tool_use_id: null };
  }
  const q = query({
    prompt: prompt(),
    options: {
      cwd,
      model: app.config.reviewerModel ?? app.config.model ?? undefined,
      pathToClaudeCodeExecutable: findClaude(app),
      allowedTools: ["Read", "Glob", "Grep"],
      disallowedTools: ["Write", "Edit", "Bash", "NotebookEdit"],
      permissionMode: "dontAsk",
      additionalDirectories: [dir],
      settingSources: [],
      maxTurns: 12,
    },
  });
  let final = "";
  for await (const m of q) {
    if (m.type === "assistant") {
      for (const b of m.message?.content ?? []) if (b.type === "text") final = b.text;
    } else if (m.type === "result" && m.subtype === "success" && m.result) final = m.result;
  }
  return final;
}

export interface Verdict {
  /** "unclear" when cograph could not read a verdict: a person decides. */
  decision: "approve" | "changes" | "unclear";
  summary: string;
  notes: { frame?: number; frameOut?: number; text: string; box?: [number, number, number, number] }[];
}

/** A note as the reviewer writes it. A field can be missing or of the wrong type. */
interface VerdictNoteJson {
  frame?: unknown;
  frameOut?: unknown;
  text: string;
  box?: unknown;
}

function isNoteJson(n: unknown): n is VerdictNoteJson {
  return !!n && typeof (n as { text?: unknown }).text === "string";
}

function isBox(b: unknown): b is [number, number, number, number] {
  return Array.isArray(b) && b.length === 4 && b.every((x: unknown) => typeof x === "number");
}

export function parseVerdict(text: string): Verdict {
  const blocks = [...text.matchAll(/```json\s*([\s\S]*?)```/g)];
  const raw = blocks.length ? blocks[blocks.length - 1][1] : text.slice(text.lastIndexOf("{\"decision\""));
  try {
    const v: { decision?: unknown; summary?: unknown; notes?: unknown } = JSON.parse(raw);
    const notes = Array.isArray(v.notes) ? v.notes.filter(isNoteJson).map((n) => ({
      frame: typeof n.frame === "number" ? n.frame : undefined,
      frameOut: typeof n.frameOut === "number" ? n.frameOut : undefined,
      text: n.text,
      box: isBox(n.box) ? n.box : undefined,
    })) : [];
    return { decision: v.decision === "changes" ? "changes" : "approve", summary: String(v.summary ?? ""), notes };
  } catch {
    return { decision: "unclear", summary: `the reviewer gave no verdict that cograph could read: ${text.slice(0, 300)}`, notes: [] };
  }
}

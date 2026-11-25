/**
 * Review: notes on frames, approvals, the automated reviewer, and the
 * message that takes the notes back to the agent of the thread.
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { execFileSync } from "node:child_process";
import type { App, Actor } from "./app.js";
import { HttpError } from "./app.js";
import { now, type Row } from "./db.js";
import { git } from "./git.js";
import { drawShapes, isShape, type Shape } from "../format/annotate.js";
import { renderDir, renderRow, type Renders } from "./renders.js";
import { loadProject } from "../node/load.js";
import { sceneShot, renderShotFrame } from "../format/render.js";
import { parseTarget } from "../format/types.js";
import type { Merges } from "./merge.js";
import { changesForRange } from "./changes.js";
import type { Space } from "./space.js";

export function publicNote(n: Row): Row {
  return { ...n, shapes: JSON.parse(n.shapes ?? "[]") };
}

export interface NoteInput {
  /** "contact": the drawing is on the contact sheet of the render, not on one frame. */
  surface?: "contact" | null;
  /** An item of the thread space. A render, a video or a sound item also gives the render. */
  itemId?: string;
  renderId?: string;
  board?: string;
  boardFrame?: string;
  threadId?: string;
  frameIn?: number | null;
  frameOut?: number | null;
  text: string;
  shapes?: unknown[];
  parentId?: string;
}

export class Review {
  merges: Merges | null = null;
  space: Space | null = null;

  constructor(private app: App, private renders: Renders) {
    renders.onDone = (r) => this.renderDone(r);
  }

  // ------------------------------------------------------------ notes

  addNote(projectId: string, input: NoteInput, actor: Actor): Row {
    const app = this.app;
    if (!input.text?.trim() && !(input.shapes?.length)) throw new HttpError(400, "a note needs a text or a drawing");
    const shapes = (input.shapes ?? []).filter(isShape) as Shape[];
    let threadId = input.threadId ?? null;
    let renderId = input.renderId ?? null;
    let itemId: string | null = input.itemId ?? null;
    let board = input.board ?? null;
    if (itemId) {
      const it = app.db.get("SELECT * FROM space_items WHERE id = ?", itemId);
      if (!it || it.project_id !== projectId) throw new HttpError(404, "no such item in the project");
      threadId = it.thread_id;
      const meta = JSON.parse(it.meta ?? "{}");
      if (it.kind === "render") renderId = it.ref;
      else if (it.kind === "media" && meta.renderId) renderId = meta.renderId;
      else if (it.kind === "board") board = it.ref;
    }
    let parent: Row | undefined;
    if (input.parentId) {
      parent = app.db.get("SELECT * FROM notes WHERE id = ?", input.parentId);
      if (!parent) throw new HttpError(404, "no such note");
      threadId = parent.thread_id;
      renderId = parent.render_id;
      itemId = parent.item_id ?? null;
    }
    if (renderId) {
      const r = renderRow(app, renderId);
      if (r.project_id !== projectId) throw new HttpError(400, "the render is not in the project");
      threadId = r.thread_id;
    }
    const id = randomUUID();
    app.db.insert("notes", {
      id, project_id: projectId, thread_id: threadId, render_id: renderId,
      item_id: itemId,
      surface: parent?.surface ?? (input.surface === "contact" && renderId ? "contact" : null),
      board: parent?.board ?? board, board_frame: parent?.board_frame ?? input.boardFrame ?? null,
      frame_in: parent ? parent.frame_in : input.surface === "contact" ? null : input.frameIn ?? null,
      frame_out: parent ? parent.frame_out : input.frameOut ?? input.frameIn ?? null,
      text: (input.text ?? "").slice(0, 4000), shapes: JSON.stringify(shapes),
      author: actor.name, author_kind: actor.kind, parent_id: parent?.id ?? null,
      status: parent ? "reply" : "open", created: now(),
    });
    const note = publicNote(app.db.get("SELECT * FROM notes WHERE id = ?", id)!);
    app.hub.emit({ type: "note", projectId, threadId: threadId ?? undefined, note });
    return note;
  }

  /** A note by its full ID, or by a prefix of eight or more hex digits, in one project. */
  findNote(projectId: string | null, id: string): Row {
    if (!/^[0-9a-f-]{8,36}$/.test(id)) throw new HttpError(400, "a note ID is eight or more hex digits");
    const rows = projectId
      ? this.app.db.all("SELECT * FROM notes WHERE project_id = ? AND id LIKE ? LIMIT 2", projectId, `${id}%`)
      : this.app.db.all("SELECT * FROM notes WHERE id LIKE ? LIMIT 2", `${id}%`);
    if (rows.length === 0) throw new HttpError(404, `no note "${id}"`);
    if (rows.length > 1) throw new HttpError(409, `"${id}" names more than one note; give more of the ID`);
    return rows[0];
  }

  setNoteStatus(id: string, status: "open" | "resolved" | "addressed", actor: Actor) {
    const n = this.findNote(null, id);
    this.app.db.update("notes", n.id, { status });
    const note = publicNote(this.app.db.get("SELECT * FROM notes WHERE id = ?", n.id)!);
    this.app.hub.emit({ type: "note", projectId: n.project_id, threadId: n.thread_id, note });
    void actor;
    return note;
  }

  notes(projectId: string, opts: { renderId?: string; threadId?: string; board?: string; itemId?: string; open?: boolean }): Row[] {
    const where = ["project_id = ?"], args: any[] = [projectId];
    if (opts.itemId) { where.push("item_id = ?"); args.push(opts.itemId); }
    if (opts.renderId) { where.push("render_id = ?"); args.push(opts.renderId); }
    if (opts.threadId) { where.push("thread_id = ?"); args.push(opts.threadId); }
    if (opts.board) { where.push("board = ?"); args.push(opts.board); }
    if (opts.open) where.push("status IN ('open', 'sent')");
    return this.app.db.all(`SELECT * FROM notes WHERE ${where.join(" AND ")} ORDER BY created`, ...args).map(publicNote);
  }

  /** An image of the frame with the drawing of the note, for the agent. */
  async noteImage(note: Row, dir: string): Promise<string | null> {
    const shapes: Shape[] = JSON.parse(note.shapes ?? "[]");
    let img: any = null;
    let w = 960, h = 540;
    if (note.render_id && note.surface === "contact") {
      const f = join(renderDir(this.app, note.render_id), "contact.png");
      if (existsSync(f)) { img = await loadImage(readFileSync(f)); w = img.width; h = img.height; }
    }
    if (!img && note.render_id && note.frame_in !== null) {
      const f = join(renderDir(this.app, note.render_id), "frames", `${String(note.frame_in).padStart(5, "0")}.jpg`);
      if (existsSync(f)) { img = await loadImage(readFileSync(f)); w = img.width; h = img.height; }
    }
    if (!img && note.item_id) {
      const it = this.app.db.get("SELECT * FROM space_items WHERE id = ?", note.item_id);
      const meta = it ? JSON.parse(it.meta ?? "{}") : {};
      if (it?.kind === "media" && meta.class === "image" && this.app.store.has(it.ref)) {
        try {
          img = await loadImage(readFileSync(this.app.store.pathOf(it.ref)));
          const k = Math.min(1, 1280 / Math.max(img.width, img.height));
          w = Math.round(img.width * k); h = Math.round(img.height * k);
        } catch { img = null; }
      }
    }
    let boardStill: any = null;
    if (!img && note.board && note.board_frame) {
      const t = note.thread_id ? this.app.db.get("SELECT * FROM threads WHERE id = ?", note.thread_id) : null;
      const root = t && existsSync(t.worktree) ? t.worktree : this.app.project(note.project_id).repo;
      const { project } = loadProject(root);
      const fr = project.boards[note.board]?.frameMap[note.board_frame];
      if (fr?.scene) {
        const pf = project.project;
        w = 960; h = Math.round((pf.height * w) / pf.width);
        boardStill = createCanvas(w, h);
        const shot = sceneShot(fr);
        renderShotFrame(boardStill.getContext("2d"), { project: pf, shot, frame: fr.scene.frame ?? 0, env: { createCanvas: (a, b) => createCanvas(a, b) as any, image: () => null }, scale: w / pf.width });
      }
    }
    if (!img && !boardStill && shapes.length === 0) return null;
    const bar = 44;
    const c = createCanvas(w, h + bar);
    const x = c.getContext("2d");
    x.fillStyle = "#121212";
    x.fillRect(0, 0, w, h + bar);
    if (img) x.drawImage(img, 0, 0, w, h);
    else if (boardStill) x.drawImage(boardStill, 0, 0);
    drawShapes(x, shapes, w, h);
    x.fillStyle = "#f5f5f5";
    x.font = '18px "DejaVu Sans"';
    x.textBaseline = "middle";
    const label = `${note.author}${note.frame_in !== null ? ` · frame ${note.frame_in}${note.frame_out !== note.frame_in ? `-${note.frame_out}` : ""}` : ""}: ${note.text}`;
    x.fillText(label.length > 90 ? label.slice(0, 89) + "…" : label, 10, h + bar / 2);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${note.id.slice(0, 8)}.png`);
    writeFileSync(file, c.toBuffer("image/png"));
    return file;
  }

  /**
   * Send the open notes of a render (or a board) to the agent of its thread,
   * as one message with an image of each drawing.
   */
  async sendNotes(projectId: string, scope: { renderId?: string; board?: string; threadId?: string }, actor: Actor): Promise<number> {
    const app = this.app;
    let threadId = scope.threadId ?? null;
    let render: Row | null = null;
    if (scope.renderId) {
      render = renderRow(app, scope.renderId);
      threadId = render.thread_id;
    }
    if (!threadId) throw new HttpError(400, "the notes have no thread to go to");
    const t = app.thread(threadId);
    if (t.state === "archived" || t.state === "merged") throw new HttpError(409, "the thread is closed");
    if (!app.onThreadMessage) throw new HttpError(503, "agents are off on this server");
    const where = render ? "render_id = ?" : "board = ? AND thread_id = ?";
    const args = render ? [render.id] : [scope.board, threadId];
    const notes = app.db.all(`SELECT * FROM notes WHERE ${where} AND status = 'open' AND parent_id IS NULL ORDER BY frame_in, created`, ...args);
    if (notes.length === 0) throw new HttpError(409, "there are no open notes to send");
    const dir = join(t.worktree, ".cograph", "notes");
    const lines: string[] = [];
    const images: { path: string; mime: string }[] = [];
    const header = render
      ? `Review notes on render v${render.version} of ${render.target} (commit ${String(render.commit_sha).slice(0, 8)}, render ${render.id.slice(0, 8)}).`
      : `Review notes on board "${scope.board}".`;
    lines.push(header, "");
    for (const [i, n] of notes.entries()) {
      const replies = app.db.all("SELECT * FROM notes WHERE parent_id = ? ORDER BY created", n.id);
      const where_ = n.board_frame ? `board frame ${n.board_frame}` : n.frame_in !== null ? `frame ${n.frame_in}${n.frame_out !== n.frame_in ? `-${n.frame_out}` : ""}` : "whole render";
      const img = await this.noteImage(n, dir).catch((e) => { console.error("note image:", e); return null; });
      if (img && images.length < 6) images.push({ path: img, mime: "image/png" });
      lines.push(`${i + 1}. [note ${n.id.slice(0, 8)}] ${where_}, by ${n.author}${n.author_kind === "agent" ? " (reviewer agent)" : ""}: ${n.text || "(see the drawing)"}`);
      if (img) lines.push(`   drawing: ${join(".cograph", "notes", `${n.id.slice(0, 8)}.png`)}`);
      for (const r of replies) lines.push(`   reply by ${r.author}: ${r.text}`);
    }
    lines.push("", "Answer each note. Commit with `cograph change -m \"...\" --note <id>` for the notes that the change answers, reply to a note with `cograph note reply <id> \"...\"` when you do not change something, then render again.");
    app.sendToThread(t.id, lines.join("\n"), actor, images);
    // Only now are the notes with the agent.
    for (const n of notes) app.db.update("notes", n.id, { status: "sent" });
    if (render) this.renders.update(render.id, { review: "changes" });
    app.hub.emit({ type: "note", projectId, threadId: t.id });
    return notes.length;
  }

  /**
   * Send all feedback of a thread to its agent as one message: each open note
   * with an image of its drawing, each file that a person put in the space,
   * and a text.
   */
  async sendFeedback(threadId: string, actor: Actor, text = ""): Promise<{ notes: number; files: number }> {
    const app = this.app;
    const t = app.thread(threadId);
    if (!this.space) throw new HttpError(500, "the space is not ready");
    // Check that the agent can take the message before anything is marked as sent.
    if (t.state === "archived" || t.state === "merged") throw new HttpError(409, "the thread is closed");
    if (!app.onThreadMessage) throw new HttpError(503, "agents are off on this server");
    const notes = app.db.all("SELECT * FROM notes WHERE thread_id = ? AND status = 'open' AND parent_id IS NULL ORDER BY created", t.id);
    const files = this.space.takeUnsentFiles(t.id);
    if (notes.length === 0 && files.length === 0 && !text.trim()) throw new HttpError(409, "there is no feedback to send: write a note, draw on an item, or add a file");
    const dir = join(t.worktree, ".cograph", "notes");
    const lines: string[] = [];
    const images: { path: string; mime: string }[] = [];
    if (text.trim()) lines.push(text.trim(), "");
    if (files.length) {
      lines.push(`${actor.name} put ${files.length} item${files.length > 1 ? "s" : ""} in the space of this thread:`);
      for (const f of files) {
        const m = f.item.meta;
        if (f.item.kind === "media") lines.push(`- ${f.item.title} (${m.class}${m.note ? `; ${m.note}` : ""}): ${m.path ? `in the project as ${m.path}` : f.rel}`);
        else if (f.item.kind === "text") lines.push(`- a note card: ${m.text ?? f.item.title}`);
        else lines.push(`- the ${f.item.kind} "${f.item.title}"`);
        if (f.isImage && images.length < 8) images.push({ path: f.path, mime: m.mime });
      }
      lines.push("A file that a person drops is part of the project: `cograph files` lists every asset of the project.", "");
    }
    if (notes.length) {
      lines.push(`${notes.length} note${notes.length > 1 ? "s" : ""}:`);
      const itemTitle = (id: string | null) => (id ? app.db.get("SELECT title FROM space_items WHERE id = ?", id)?.title : null);
      for (const [i, n] of notes.entries()) {
        const replies = app.db.all("SELECT * FROM notes WHERE parent_id = ? ORDER BY created", n.id);
        const r = n.render_id ? app.db.get("SELECT version, target, draft FROM renders WHERE id = ?", n.render_id) : null;
        const on = n.board_frame ? `board ${n.board} frame ${n.board_frame}`
          : r ? `${String(r.target).startsWith("file:") ? r.target.slice(5) : `${r.draft ? "draft" : `v${r.version}`} ${r.target}`}${n.frame_in !== null ? `, frame ${n.frame_in}${n.frame_out !== n.frame_in ? `-${n.frame_out}` : ""}` : ""}`
          : itemTitle(n.item_id) ?? "the thread";
        // A drawing that cannot be drawn (a damaged frame) must not stop the feedback.
        const img = await this.noteImage(n, dir).catch((e) => { console.error("note image:", e); return null; });
        if (img && images.length < 10) images.push({ path: img, mime: "image/png" });
        lines.push(`${i + 1}. [note ${n.id.slice(0, 8)}] on ${on}, by ${n.author}${n.author_kind === "agent" ? " (reviewer agent)" : ""}: ${n.text || "(see the drawing)"}`);
        if (img) lines.push(`   drawing: ${join(".cograph", "notes", `${n.id.slice(0, 8)}.png`)}`);
        for (const rp of replies) lines.push(`   reply by ${rp.author}: ${rp.text}`);
      }
      lines.push("", "Answer each note: commit with `cograph change -m \"...\" --note <id>` for the notes that a change answers, or reply with `cograph note reply <id> \"...\"`. Put what you want reviewed next in the space with `cograph show`, or render with `cograph render`.");
    }
    app.sendToThread(t.id, lines.join("\n"), actor, images);
    // Only now is the feedback with the agent.
    for (const n of notes) {
      app.db.update("notes", n.id, { status: "sent" });
      if (n.render_id) this.safeReview(n.render_id);
    }
    this.space.markSent(t.id, files.map((f) => f.item.id));
    app.hub.emit({ type: "note", projectId: t.project_id, threadId: t.id });
    return { notes: notes.length, files: files.length };
  }

  private safeReview(renderId: string) {
    try { this.renders.update(renderId, { review: "changes" }); } catch { /* the render is gone */ }
  }

  // ------------------------------------------------------------ approvals

  approvals(projectId: string, opts: { renderId?: string; threadId?: string }): Row[] {
    if (opts.renderId) return this.app.db.all("SELECT * FROM approvals WHERE render_id = ? ORDER BY created", opts.renderId);
    if (opts.threadId) return this.app.db.all("SELECT * FROM approvals WHERE thread_id = ? ORDER BY created", opts.threadId);
    return this.app.db.all("SELECT * FROM approvals WHERE project_id = ? ORDER BY created DESC LIMIT 200", projectId);
  }

  /** A person approves a render. The thread goes into the merge queue. */
  async approveRender(renderId: string, actor: Actor, body?: string): Promise<Row> {
    const app = this.app;
    if (actor.kind !== "person") throw new HttpError(403, "only a person can approve a render");
    const r = renderRow(app, renderId);
    if (r.draft) throw new HttpError(400, "a draft cannot be approved");
    if (r.status !== "done") throw new HttpError(409, "the render is not done");
    app.db.insert("approvals", { id: randomUUID(), project_id: r.project_id, render_id: r.id, thread_id: r.thread_id, decision: "approve", author: actor.name, author_kind: "person", body: body ?? null, created: now() });
    this.renders.update(r.id, { review: "approved" });
    let merge: Row | null = null;
    if (r.thread_id) {
      const t = app.thread(r.thread_id);
      app.addItem(t.id, "event", actor.name, { text: `${actor.name} approved v${r.version} of ${r.target}${body ? `: ${body}` : ""}`, event: "approved", renderId: r.id });
      app.updateThread(t.id, { state: "approved", auto_rounds: 0 });
      merge = await this.merges!.enqueue(t, r, actor);
    }
    return { render: renderRow(app, r.id), merge };
  }

  /** A person approves a board of a thread. Shot threads can then start from its frames. */
  async approveBoard(projectId: string, threadId: string | null, board: string, actor: Actor, body?: string): Promise<Row> {
    const app = this.app;
    if (actor.kind !== "person") throw new HttpError(403, "only a person can approve a board");
    const root = app.sourceRoot(projectId, threadId);
    const sha = (await git(root, ["rev-parse", "HEAD"])).stdout.trim();
    app.db.insert("approvals", { id: randomUUID(), project_id: projectId, thread_id: threadId, board, decision: "approve", author: actor.name, author_kind: "person", body: body ?? `commit ${sha.slice(0, 8)}`, created: now() });
    let merge: Row | null = null;
    if (threadId) {
      const t = app.thread(threadId);
      app.addItem(threadId, "event", actor.name, { text: `${actor.name} approved board "${board}"`, event: "approved" });
      app.updateThread(threadId, { state: "approved" });
      merge = await this.merges!.enqueue(t, null, actor);
    }
    app.hub.emit({ type: "board", projectId, threadId: threadId ?? undefined, board });
    return { ok: true, merge };
  }

  boardApproved(projectId: string, board: string): boolean {
    return !!this.app.db.get("SELECT id FROM approvals WHERE project_id = ? AND board = ? AND decision = 'approve'", projectId, board);
  }

  // ------------------------------------------------------------ the automated reviewer

  private renderDone(r: Row) {
    const app = this.app;
    if (!r.thread_id) { this.renders.update(r.id, { review: "ready" }); return; }
    const checks = r.checks ? JSON.parse(r.checks) : null;
    app.addItem(r.thread_id, "event", "cograph", {
      text: `render v${r.version} of ${r.target} is done; checks: ${checks?.status ?? "?"}`,
      event: "render-done", renderId: r.id,
    });
    if (!app.config.autoReview || !app.config.agents) { this.renders.update(r.id, { review: "ready" }); return; }
    this.renders.update(r.id, { review: "agent-review" });
    this.runReviewer(r).catch((e) => {
      try {
        app.addItem(r.thread_id, "error", "reviewer", { text: `the reviewer agent failed: ${e?.message ?? e}` });
        this.renders.update(r.id, { review: "ready" });
      } catch (e2) {
        // The thread or the project is gone.
        console.error("reviewer:", e2);
      }
    });
  }

  private async runReviewer(r: Row) {
    const app = this.app;
    const t = app.thread(r.thread_id);
    const dir = renderDir(app, r.id);
    const checks = JSON.parse(r.checks ?? "{}");
    const { project } = loadProject(existsSync(t.worktree) ? t.worktree : app.project(t.project_id).repo);
    const target = parseTarget(r.target);
    const shot = target?.kind === "shot" ? project.shots[target.id] : null;
    const boardFrame = shot?.board ? project.boards[shot.board.board]?.frameMap[shot.board.frame] : null;
    const repo = app.project(t.project_id).repo;
    const stat = (await git(repo, ["diff", "--stat", `${t.base}..${r.commit_sha}`])).stdout.trim();
    const patch = (await git(repo, ["diff", `${t.base}..${r.commit_sha}`, "--", "*.json", "*.md"])).stdout;
    const changes = await changesForRange(app, t.project_id, repo, t.base, r.commit_sha);
    const openNotes = app.db.all("SELECT * FROM notes WHERE thread_id = ? AND status IN ('open','sent') AND parent_id IS NULL", t.id);
    const repliesOf = (id: string) => app.db.all("SELECT author, text FROM notes WHERE parent_id = ? ORDER BY created", id);
    const commitCount = Number((await git(repo, ["rev-list", "--count", `${t.base}..${r.commit_sha}`])).stdout.trim() || 0);
    const withoutTrailer = (await git(repo, ["log", "--format=%H%x09%s%x09%(trailers:key=Cograph-Change,valueonly)", `${t.base}..${r.commit_sha}`])).stdout
      .split("\n").filter(Boolean).map((l) => l.split("\t")).filter((p) => !p[2]?.trim()).map((p) => `${p[0].slice(0, 8)} ${p[1]}`);

    const content: any[] = [];
    const text = [
      `You are the automated reviewer of cograph, a motion-graphics system. Review render v${r.version} of ${r.target} from the thread "${t.title}".`,
      "A person reviews after you. Your job: catch real problems before the person spends time. Look at the contact sheet (twelve frames across the render) and compare it with the brief, the board frame and the open notes.",
      "Ask for changes only for real problems: a broken or missing element, text that is cut off or not readable, a clear mismatch with the brief or the board, a failed check, an open note that the change did not answer, or an agent commit without a Cograph-Change trailer. A matter of taste is not a reason to ask for changes.",
      "Judge the thread against its own task. Do not ask for work outside the task (for example changes to other shots); mention it in the summary instead. A note that the agent answered with a reply is answered: ask again only if the reply is wrong.",
      "",
      `## Brief\n${(project.brief ?? "(none)").slice(0, 3000)}`,
      shot ? `## Shot\n${shot.name ?? shot.id}: ${shot.description ?? ""} (${shot.duration} frames)` : "",
      boardFrame ? `## Board frame ${boardFrame.id}\n${boardFrame.description ?? ""}\nMotion: ${boardFrame.motion ?? ""}\nSound: ${boardFrame.sound ?? ""}` : "",
      `## Automated checks: ${checks.status}\n${(checks.checks ?? []).map((c: any) => `- ${c.title}: ${c.status}, ${c.detail}`).join("\n")}`,
      `## Change log\n${changes.map((c) => `- ${c.author}: ${c.reason}${c.note_id ? ` (answers note ${String(c.note_id).slice(0, 8)})` : ""}`).join("\n") || "(no records)"}`,
      withoutTrailer.length ? `## Commits without a Cograph-Change trailer\n${withoutTrailer.join("\n")}` : `## Trailers\nAll ${commitCount} commits of the thread have a Cograph-Change trailer.`,
      `## Task of the thread\n${t.title}`,
      `## Open notes\n${openNotes.map((n) => [`- [${n.id.slice(0, 8)}] ${n.frame_in !== null ? `frame ${n.frame_in}` : ""} ${n.author}: ${n.text}`, ...repliesOf(n.id).map((x) => `  reply by ${x.author}: ${x.text}`)].join("\n")).join("\n") || "(none)"}`,
      `## Diff stat\n${stat.slice(0, 3000)}`,
      `## Diff of the source (cut to 20000 characters)\n${patch.slice(0, 20000)}`,
      "",
      `The full frames are JPEG files in ${join(dir, "frames")} (frame N is ${"NNNNN"}.jpg with five digits). Read a few more frames if the contact sheet does not show enough.`,
      "",
      "End your answer with one fenced json block, and nothing after it:",
      "```json",
      '{"decision": "approve" | "changes", "summary": "two or three sentences", "notes": [{"frame": 12, "frameOut": 20, "text": "what is wrong and what to do", "box": [x, y, w, h]}]}',
      "```",
      "`box` is optional, in coordinates from 0 to 1 of the frame. Give at most six notes.",
    ].filter(Boolean).join("\n");
    content.push({ type: "text", text });
    const contact = join(dir, "contact.png");
    if (existsSync(contact)) content.push({ type: "image", source: { type: "base64", media_type: "image/png", data: readFileSync(contact).toString("base64") } });
    if (boardFrame?.scene) {
      const pf = project.project;
      const w = 960, h = Math.round((pf.height * w) / pf.width);
      const c = createCanvas(w, h);
      renderShotFrame(c.getContext("2d"), { project: pf, shot: sceneShot(boardFrame), frame: boardFrame.scene.frame ?? 0, env: { createCanvas: (a, b) => createCanvas(a, b) as any, image: () => null }, scale: w / pf.width });
      content.push({ type: "text", text: `The board frame ${boardFrame.id} as drawn by the board:` });
      content.push({ type: "image", source: { type: "base64", media_type: "image/png", data: c.toBuffer("image/png").toString("base64") } });
    }
    const item = app.addItem(t.id, "event", "reviewer", { text: `the reviewer agent is reviewing v${r.version}`, event: "review-start", renderId: r.id });
    let final = "";
    async function* prompt() {
      yield { type: "user" as const, message: { role: "user" as const, content }, parent_tool_use_id: null };
    }
    let claudePath: string | undefined = app.config.claudePath ?? undefined;
    if (!claudePath) { try { claudePath = execFileSync("which", ["claude"], { encoding: "utf8" }).trim() || undefined; } catch { /* use the bundled one */ } }
    const q = query({
      prompt: prompt() as any,
      options: {
        cwd: existsSync(t.worktree) ? t.worktree : repo,
        model: app.config.reviewerModel ?? app.config.model ?? undefined,
        pathToClaudeCodeExecutable: claudePath,
        allowedTools: ["Read", "Glob", "Grep"],
        disallowedTools: ["Write", "Edit", "Bash", "NotebookEdit"],
        permissionMode: "dontAsk" as any,
        additionalDirectories: [dir],
        settingSources: [],
        maxTurns: 12,
      },
    });
    for await (const m of q) {
      if (m.type === "assistant") {
        for (const b of (m as any).message?.content ?? []) if (b.type === "text") final = b.text;
      } else if (m.type === "result" && (m as any).result) final = (m as any).result;
    }
    const verdict = parseVerdict(final);
    app.updateItem(item.id, { text: `the reviewer agent reviewed v${r.version}` });
    const reviewer: Actor = { kind: "agent", name: "reviewer" };
    app.db.insert("approvals", { id: randomUUID(), project_id: t.project_id, render_id: r.id, thread_id: t.id, decision: verdict.decision, author: "reviewer", author_kind: "agent", body: verdict.summary, created: now() });
    for (const n of verdict.notes.slice(0, 6)) {
      const shapes: Shape[] = n.box ? [{ type: "box", x: n.box[0], y: n.box[1], w: n.box[2], h: n.box[3], color: "#f59e0b", width: 0.004 }] : [];
      const frame = Math.max(0, Math.min((JSON.parse(r.info ?? "{}").frames ?? 1) - 1, Math.round(n.frame ?? 0)));
      this.addNote(t.project_id, { renderId: r.id, frameIn: frame, frameOut: Math.max(frame, Math.round(n.frameOut ?? frame)), text: n.text, shapes }, reviewer);
    }
    app.addItem(t.id, "review", "reviewer", { renderId: r.id, decision: verdict.decision, summary: verdict.summary, notes: verdict.notes.length });
    const fresh = app.thread(t.id);
    if (verdict.decision === "changes" && verdict.notes.length > 0 && fresh.auto_rounds < app.config.maxAutoRounds && fresh.state === "active") {
      app.updateThread(t.id, { auto_rounds: fresh.auto_rounds + 1 });
      await this.sendNotes(t.project_id, { renderId: r.id }, reviewer);
      this.renders.update(r.id, { review: "agent-changes" });
    } else {
      this.renders.update(r.id, { review: "ready" });
    }
  }
}

export interface Verdict {
  /** "unclear" when cograph could not read a verdict: a person decides. */
  decision: "approve" | "changes" | "unclear";
  summary: string;
  notes: { frame?: number; frameOut?: number; text: string; box?: [number, number, number, number] }[];
}

export function parseVerdict(text: string): Verdict {
  const blocks = [...text.matchAll(/```json\s*([\s\S]*?)```/g)];
  const raw = blocks.length ? blocks[blocks.length - 1][1] : text.slice(text.lastIndexOf("{\"decision\""));
  try {
    const v = JSON.parse(raw);
    const notes = Array.isArray(v.notes) ? v.notes.filter((n: any) => n && typeof n.text === "string").map((n: any) => ({
      frame: typeof n.frame === "number" ? n.frame : undefined,
      frameOut: typeof n.frameOut === "number" ? n.frameOut : undefined,
      text: n.text,
      box: Array.isArray(n.box) && n.box.length === 4 && n.box.every((x: unknown) => typeof x === "number") ? n.box : undefined,
    })) : [];
    return { decision: v.decision === "changes" ? "changes" : "approve", summary: String(v.summary ?? ""), notes };
  } catch {
    return { decision: "unclear", summary: `the reviewer gave no verdict that cograph could read: ${text.slice(0, 300)}`, notes: [] };
  }
}

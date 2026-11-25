/**
 * The routes of review: notes, drawovers and boards.
 */
import { join } from "node:path";
import { HttpError, publicThread, slug } from "../app.js";
import type { NoteInput } from "../review.js";
import { describe as describeDrawover, crop as cropDrawover } from "../drawover.js";
import { fps } from "../../format/animate.js";
import type { BoardApproved, Drawover, Note, NoteStatus, Thread } from "../../api/types.js";
import { inProject, json, list, optText, person, serveFile, type Body, type Ctx, type Route } from "./common.js";

type SettableStatus = Extract<NoteStatus, "open" | "resolved" | "addressed">;

function isSettable(v: unknown): v is SettableStatus {
  return v === "open" || v === "resolved" || v === "addressed";
}

/** A frame number, null, or undefined when the field is missing or not a number. */
function frame(v: unknown): number | null | undefined {
  return typeof v === "number" ? v : v === null ? null : undefined;
}

/** The note that a body describes. */
function noteInput(b: Body): NoteInput {
  return {
    surface: b.surface === "contact" ? "contact" : null,
    itemId: optText(b.itemId), renderId: optText(b.renderId), board: optText(b.board), boardFrame: optText(b.boardFrame), threadId: optText(b.threadId),
    frameIn: frame(b.frameIn), frameOut: frame(b.frameOut),
    text: optText(b.text),
    shapes: Array.isArray(b.shapes) ? b.shapes : undefined,
  };
}

async function addNote(c: Ctx): Promise<Note> {
  const { app, review } = c.s;
  inProject(app, c.actor, c.params[0]);
  const b = await json(c);
  const parentId = b.parentId ? review.findNote(c.params[0], String(b.parentId)).id : undefined;
  return review.addNote(c.params[0], { ...noteInput(b), parentId }, c.actor);
}

/** A drawover waits in the composer of the chat until the message goes. */
async function addDrawover(c: Ctx): Promise<Note> {
  const { app, review } = c.s;
  inProject(app, c.actor, c.params[0]);
  const b = await json(c);
  const shapes = list(b.shapes);
  const n = review.addNote(c.params[0], { ...noteInput(b), shapes, text: String(b.text ?? "").trim() || (shapes.length ? "" : "(this frame)") }, c.actor);
  app.db.update("notes", n.id, { status: "draft" });
  return { ...n, status: "draft" };
}

/** The drawover of the path, after the check that the caller may read it. */
function drawover(c: Ctx) {
  const n = c.s.review.findNote(null, c.params[0]);
  inProject(c.s.app, c.actor, n.project_id);
  return n;
}

async function crop(c: Ctx) {
  const n = drawover(c);
  const q = c.url.searchParams;
  const rect = q.get("rect")?.split(",").map(Number);
  if (rect && (rect.length !== 4 || rect.some((v) => !Number.isFinite(v)))) throw new HttpError(400, "rect is x,y,w,h from 0 to 1");
  const png = await cropDrawover(c.s.app, n, { shape: q.has("shape") ? Number(q.get("shape")) : undefined, rect: rect && [rect[0], rect[1], rect[2], rect[3]], pad: q.has("pad") ? Number(q.get("pad")) : undefined });
  c.res.writeHead(200, { "content-type": "image/png", "content-security-policy": "sandbox", "x-content-type-options": "nosniff", "cache-control": "no-store" });
  c.res.end(png);
}

/** Start one shot thread for each frame of an approved board. */
async function startShots(c: Ctx): Promise<{ threads: Thread[] }> {
  const { app, review } = c.s;
  person(c.actor);
  const pid = c.params[0], boardId = decodeURIComponent(c.params[1]);
  const body = await json(c);
  if (!review.boardApproved(pid, boardId)) throw new HttpError(409, "approve the board first");
  const { project } = app.source(pid, optText(body.thread) ?? null);
  const board = project.boards[boardId];
  if (!board) throw new HttpError(404, `no board "${boardId}"`);
  const existing = new Set(app.threads(pid).map((t) => JSON.parse(t.meta ?? "{}").boardFrame).filter(Boolean));
  const made: Thread[] = [];
  for (const fid of board.frames) {
    const fr = board.frameMap[fid];
    if (!fr || existing.has(`${boardId}/${fid}`)) continue;
    if (body.frames && !list(body.frames).includes(fid)) continue;
    const shotId = fr.shot ?? slug(fr.title ?? fid).replace(/-/g, "_");
    const t = await app.createThread(pid, { title: `Shot ${shotId}: ${fr.title ?? fid}`, kind: "shot", base: "main", target: `shot:${shotId}`, meta: { boardFrame: `${boardId}/${fid}` } }, c.actor);
    const prompt = [
      `Build shot "${shotId}" from frame ${fid} of the approved board "${boardId}".`,
      "",
      `Title: ${fr.title ?? ""}`,
      `What happens: ${fr.description ?? ""}`,
      `Motion: ${fr.motion ?? ""}`,
      `Sound: ${fr.sound ?? ""}`,
      `Duration: ${fr.duration ?? 90} frames at ${fps(project.project.rate)} fps.`,
      "",
      `The board frame file is boards/${boardId}/frames/${fid}.json. Its "scene" is a still of the look; use it as the start of the shot.`,
      `Write the shot to shots/${shotId}/ with "board": {"board": "${boardId}", "frame": "${fid}"} in shot.json, and set "shot": "${shotId}" in the board frame file.`,
      `Then commit with cograph change, and render with \`cograph render shot:${shotId}\`.`,
    ].join("\n");
    app.sendToThread(t.id, prompt, c.actor);
    made.push(publicThread(app.thread(t.id)));
  }
  return { threads: made };
}

export const reviewRoutes: Route[] = [
  ["GET", "/api/projects/:p/notes", (c): Note[] => {
    inProject(c.s.app, c.actor, c.params[0]);
    const q = c.url.searchParams;
    return c.s.review.notes(c.params[0], { renderId: q.get("render") ?? undefined, threadId: q.get("thread") ?? undefined, board: q.get("board") ?? undefined, itemId: q.get("item") ?? undefined, open: q.get("open") === "1" });
  }],
  ["POST", "/api/projects/:p/notes", addNote],
  ["POST", "/api/notes/:n/status", async (c): Promise<Note> => {
    const b = await json(c);
    if (!isSettable(b.status)) throw new HttpError(400, "status must be open, resolved or addressed");
    inProject(c.s.app, c.actor, c.s.review.findNote(null, c.params[0]).project_id);
    return c.s.review.setNoteStatus(c.params[0], b.status, c.actor);
  }],
  ["POST", "/api/projects/:p/drawovers", addDrawover],
  ["GET", "/api/drawovers/:n", async (c): Promise<Drawover> => describeDrawover(c.s.app, drawover(c))],
  ["GET", "/api/drawovers/:n/image", async (c) => {
    const n = drawover(c);
    const dir = join(c.s.app.config.home, "tmp", "drawovers");
    const f = await c.s.review.noteImage(n, dir);
    if (!f) throw new HttpError(404, "the drawover has no image");
    return serveFile(c.req, c.res, f);
  }],
  ["GET", "/api/drawovers/:n/crop", crop],
  ["POST", "/api/projects/:p/boards/:b/approve", async (c): Promise<BoardApproved> => {
    const b = await json(c);
    return c.s.review.approveBoard(c.params[0], optText(b.thread) ?? null, decodeURIComponent(c.params[1]), c.actor, optText(b.body));
  }],
  ["POST", "/api/projects/:p/boards/:b/send-notes", async (c): Promise<{ sent: number }> => {
    person(c.actor);
    const b = await json(c);
    if (!b.thread) throw new HttpError(400, "name the thread of the board");
    return { sent: await c.s.review.sendNotes(c.params[0], { board: decodeURIComponent(c.params[1]), threadId: String(b.thread) }, c.actor) };
  }],
  ["POST", "/api/projects/:p/boards/:b/shots", startShots],
];

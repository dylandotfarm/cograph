/**
 * A message from a person to the agent of a thread, with what goes with it:
 * files, drawovers, cards of the space, and @ references.
 *
 * The agent reads the words and a line for each attachment. The chat shows
 * the words and a chip for each attachment.
 */
import { writeFileSync } from "node:fs";
import { basename, extname, join, relative } from "node:path";
import type { Display } from "../app.js";
import { HttpError } from "../app.js";
import type { NoteRow, SpaceItemRow, ThreadRow } from "../db.js";
import { importIntoThread, importedLine } from "../intake.js";
import { describe as describeDrawover } from "../drawover.js";
import { publicRender, renderRow } from "../renders.js";
import { readManifest } from "../store.js";
import { Ref, hasToken, renderRefLine } from "../../api/refs.js";
import { locate } from "../ext/registry.js";
import { readItems } from "../ext/items.js";
import { UNTITLED, nameThread } from "../title.js";
import type { Ok } from "../../api/types.js";
import { inProject, isRecord, json, list, MIME, person, recordAsset, type Ctx } from "./common.js";

/** The message as it grows: what the agent reads, its images, and what the chat shows. */
interface Draft {
  text: string;
  images: { path: string; mime: string }[];
  display: Display;
}

interface SavedFile {
  rel: string;
  name: string;
  hash: string;
  /** The path of the file in the project, when it is an asset of the project. */
  path: string | null;
}

/** Write the files of the message into the thread file store, and make each one part of the project. */
async function saveFiles(c: Ctx, t: ThreadRow, files: unknown[], m: Draft): Promise<SavedFile[]> {
  const { app } = c.s;
  const saved: string[] = [];
  for (const f of files.filter(isRecord)) {
    const dir = app.threadFilesDir(t.id);
    const name = `${Date.now()}-${basename(String(f.name)).replace(/[^A-Za-z0-9._-]/g, "_")}`;
    const p = join(dir, name);
    writeFileSync(p, Buffer.from(String(f.data), "base64"));
    saved.push(relative(t.worktree, p));
    const ext = extname(name).toLowerCase();
    if ([".png", ".jpg", ".jpeg", ".webp", ".gif"].includes(ext)) m.images.push({ path: p, mime: MIME[ext] });
  }
  // Each file is part of the project before the agent reads the message.
  const savedFiles: SavedFile[] = [];
  for (const rel of saved) {
    const name = basename(rel).replace(/^\d+-/, "");
    try {
      const { hash } = await recordAsset(app, t.project_id, join(t.worktree, rel), name, c.actor);
      const imp = await importIntoThread(app, t, hash, name, c.actor);
      savedFiles.push({ rel, name, hash, path: imp?.path ?? null });
      m.text += savedFiles.length === 1 ? `\n\nFiles from ${c.actor.name}:` : "";
      m.text += `\n- ${name}${imp ? importedLine(imp) : `: ${rel}`}`;
    } catch (e) {
      console.error("intake:", e);
      m.text += `${savedFiles.length === 0 ? `\n\nFiles from ${c.actor.name}:` : ""}\n- ${name}: ${rel}`;
    }
    m.display.chips.push({ kind: "file", id: rel, label: name });
  }
  if (saved.length) m.text += "\n`cograph files` lists every asset of the project.";
  return savedFiles;
}

/** Drawovers: an image of each drawing, and the JSON of its shapes. */
async function addDrawovers(c: Ctx, t: ThreadRow, ids: unknown[], m: Draft): Promise<NoteRow[]> {
  const { app, review } = c.s;
  const drawovers: NoteRow[] = [];
  for (const id of ids.slice(0, 12)) {
    const n = review.findNote(t.project_id, String(id));
    if (n.thread_id !== t.id) throw new HttpError(400, "the drawover is not in this thread");
    drawovers.push(n);
    const img = await review.noteImage(n, join(t.worktree, ".cograph", "notes")).catch(() => null);
    if (img) m.images.push({ path: img, mime: "image/png" });
    const d = await describeDrawover(app, n);
    m.text += `\n\n[drawover ${d.id}]${img ? ` image: .cograph/notes/${n.id.slice(0, 8)}.png` : ""}\n\`\`\`json\n${JSON.stringify(d, null, 1)}\n\`\`\``;
    m.display.chips.push({ kind: "drawover", id: n.id, label: `drawover ${d.id}` });
  }
  if (drawovers.length) m.text += `\n\nAsk for more of a drawover: \`cograph drawover <id>\` prints its JSON, and \`cograph crop <id> --shape N\` writes a full-size crop of the region of shape N (\`--rect x,y,w,h\` for any region, from 0 to 1).`;
  return drawovers;
}

/** Cards of the space that go with the message. */
function addCards(c: Ctx, t: ThreadRow, ids: unknown[], m: Draft): SpaceItemRow[] {
  const { space } = c.s;
  const cards = ids.slice(0, 20).map((id) => space.item(String(id))).filter((it) => it.thread_id === t.id);
  const cardFiles = space.copyToWorktree(t.id, cards);
  if (cardFiles.length) {
    m.text += `\n\nFrom the space:\n${cardFiles.map((f) => `- ${f.item.title}${f.rel ? `: ${f.rel}` : ""}${f.item.kind === "text" ? `: ${f.item.meta.text}` : ""}`).join("\n")}`;
    for (const f of cardFiles) if (f.isImage && m.images.length < 12) m.images.push({ path: f.path, mime: f.item.meta.mime ?? "" });
    for (const f of cardFiles) m.display.chips.push({ kind: "item", id: f.item.id, label: f.item.title });
  }
  return cards;
}

/**
 * The @ references of the message: a line for each one that the text uses.
 * A reference to a render or an asset of another project is an error.
 */
function addRefs(c: Ctx, t: ThreadRow, refs: unknown[], m: Draft) {
  const lines: string[] = [];
  for (const raw of refs.slice(0, 20)) {
    const parsed = Ref.safeParse(raw);
    if (!parsed.success) throw new HttpError(400, "a reference of the message is not valid");
    const ref = parsed.data;
    if (!hasToken(m.display.text, ref.token) || lines.some((l) => l.startsWith(`${ref.token}:`))) continue;
    lines.push(ref.kind === "asset" ? assetRefLine(c, t, ref) : ref.kind === "ext" ? extRefLine(c, t, ref, m) : renderRefLine(ref, projectRender(c, t, ref.renderId)));
  }
  if (lines.length) m.text += `\n\nReferences:\n${lines.map((l) => `- ${l}`).join("\n")}`;
}

function projectRender(c: Ctx, t: ThreadRow, id: string) {
  const r = publicRender(renderRow(c.s.app, id));
  if (r.project_id !== t.project_id) throw new HttpError(400, "the render is not in this project");
  return r;
}

/** The line of an item of an extension: its label, its text, and its image, which the agent sees. */
function extRefLine(c: Ctx, t: ThreadRow, ref: Extract<Ref, { kind: "ext" }>, m: Draft): string {
  const loc = locate(c.s.app, ref.ext);
  const item = readItems(c.s.app, loc, t.project_id).find((i) => i.id === ref.id);
  if (!item) throw new HttpError(400, `the extension "${loc.name}" has no item "${ref.id}" now`);
  if (item.image && c.s.app.store.has(item.image) && m.images.length < 12) m.images.push({ path: c.s.app.store.pathOf(item.image), mime: c.s.app.db.get<{ mime: string | null }>("SELECT mime FROM assets WHERE hash = ?", item.image)?.mime ?? "image/png" });
  return `${ref.token}: ${item.label}, an item of the extension "${loc.name}" (${loc.scope}).${item.image ? " Its image is with this message." : ""} ${item.text}`;
}

function assetRefLine(c: Ctx, t: ThreadRow, ref: Extract<Ref, { kind: "asset" }>): string {
  const known = c.s.app.db.get("SELECT hash FROM project_assets WHERE project_id = ? AND hash = ?", t.project_id, ref.hash);
  if (!known) throw new HttpError(400, "the asset is not in this project");
  const path = Object.entries(readManifest(t.worktree).assets).find(([, e]) => e.hash === ref.hash)?.[0];
  return `${ref.token}: the asset ${ref.name}${path ? ` at ${path}` : ` (hash ${ref.hash}), not in this branch: \`cograph files\` lists every asset of the project`}.`;
}

export async function sendMessage(c: Ctx): Promise<Ok> {
  const { app, space } = c.s;
  person(c.actor);
  let t = app.thread(c.params[0]);
  inProject(app, c.actor, t.project_id);
  const b = await json(c);
  // A message to a settled thread revives it.
  if (t.state === "merged" || t.state === "archived") {
    if (!app.onThreadMessage) throw new HttpError(503, "agents are off on this server");
    t = await app.reviveThread(t.id, c.actor);
  }
  const text = String(b.text ?? "").trim();
  const first = !app.db.get("SELECT id FROM items WHERE thread_id = ? AND kind = 'user'", t.id);
  const m: Draft = { text, images: [], display: { text, chips: [] } };
  const savedFiles = await saveFiles(c, t, list(b.files), m);
  const drawovers = await addDrawovers(c, t, list(b.drawovers), m);
  const cards = addCards(c, t, list(b.items), m);
  addRefs(c, t, list(b.refs), m);
  m.text = m.text.trim();
  if (!m.text) throw new HttpError(400, "the message is empty");
  app.sendToThread(t.id, m.text, c.actor, m.images, m.display);
  for (const n of drawovers) app.db.update("notes", n.id, { status: "sent" });
  space.markSent(t.id, cards.map((x) => x.id));
  if (first && app.thread(t.id).title === UNTITLED) nameThread(app, t.id, String(b.text ?? "") || m.text).catch(() => {});
  // A file in the chat is also a card in the space, so the review keeps it. The message carried it, so it is sent.
  for (const [i, f] of savedFiles.entries()) {
    try {
      space.addFile(t.id, f.hash, f.name, c.actor, { sent: true, note: i === 0 && b.text ? String(b.text).slice(0, 200) : undefined, path: f.path });
    } catch (e) {
      console.error("space:", e);
    }
  }
  return { ok: true };
}

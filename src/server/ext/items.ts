/**
 * The items that extensions give to the @ menu of the chat. Each extension
 * keeps one list for each project. A panel or an action sets the list; the
 * composer offers each item; the message gives the agent the text and the
 * image of each item that it names.
 */
import type { App } from "../app.js";
import { HttpError } from "../app.js";
import { checkAnswer } from "../../api/check.js";
import { ExtItemIn, type ExtItem } from "../../api/extensions.js";
import type { ExtLoc } from "./registry.js";

const MAX_ITEMS = 500;

function keyOf(loc: ExtLoc, projectId: string): string {
  return `extitems:${loc.scope === "project" ? `p.${loc.projectId}.${loc.name}` : loc.key}:${projectId}`;
}

export function readItems(app: App, loc: ExtLoc, projectId: string): ExtItemIn[] {
  const row = app.db.get<{ value: string }>("SELECT value FROM settings WHERE key = ?", keyOf(loc, projectId));
  return row ? (JSON.parse(row.value) as ExtItemIn[]) : [];
}

/** Put items in the list: a new item, or an item in place of the item with its id. With `replace`, the list is only these items. */
export function setItems(app: App, loc: ExtLoc, projectId: string, raw: unknown[], replace: boolean): ExtItemIn[] {
  const items: ExtItemIn[] = raw.map((x) => {
    const r = checkAnswer(ExtItemIn, x);
    if (!r.ok) throw new HttpError(400, `an item is not correct: ${r.problem}`);
    return r.data;
  });
  const list = replace ? [] : readItems(app, loc, projectId).filter((o) => !items.some((n) => n.id === o.id));
  const out = [...list, ...items];
  if (out.length > MAX_ITEMS) throw new HttpError(413, `an extension has at most ${MAX_ITEMS} items in a project`);
  app.db.run("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", keyOf(loc, projectId), JSON.stringify(out));
  return out;
}

export function removeItem(app: App, loc: ExtLoc, projectId: string, id: string) {
  const list = readItems(app, loc, projectId).filter((i) => i.id !== id);
  app.db.run("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", keyOf(loc, projectId), JSON.stringify(list));
}

/** The items of these extensions in a project, for the @ menu. */
export function itemsOf(app: App, locs: ExtLoc[], projectId: string): ExtItem[] {
  return locs.flatMap((l) => readItems(app, l, projectId).map((i) => ({ ...i, ext: l.key, extName: l.name })));
}

/** The image of each item of each extension in a project: the asset store keeps these files. */
export function itemImages(app: App, projectId: string): { hash: string; ext: string; id: string }[] {
  const rows = app.db.all<{ key: string; value: string }>("SELECT key, value FROM settings WHERE key LIKE 'extitems:%' AND key LIKE ?", `%:${projectId}`);
  return rows.flatMap((r) => {
    const ext = r.key.slice("extitems:".length, r.key.length - projectId.length - 1);
    return (JSON.parse(r.value) as ExtItemIn[]).flatMap((i) => (i.image ? [{ hash: i.image, ext, id: i.id }] : []));
  });
}

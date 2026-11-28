/**
 * The routes that join extensions to the rest of cograph: the items that
 * extensions give to the @ menu of the chat, and the site of a zip artifact.
 */
import { HttpError } from "../app.js";
import type { ExtItem, ExtItemIn } from "../../api/extensions.js";
import type { Ok } from "../../api/types.js";
import { locate, personOf, visibleLocs } from "../ext/registry.js";
import { itemsOf, removeItem, setItems } from "../ext/items.js";
import { siteOf } from "../ext/sites.js";
import { inProject, json, list, optString, type Ctx, type Route } from "./common.js";

/** The project of an item request: the body, the query, the thread of an agent, or the project of a project extension. */
function projectOf(c: Ctx, body?: Record<string, unknown>): string {
  const loc = locate(c.s.app, c.params[0]);
  const agent = c.actor.kind === "agent" && c.actor.threadId ? c.s.app.thread(c.actor.threadId).project_id : null;
  const p = optString(body?.project) ?? c.url.searchParams.get("project") ?? agent ?? loc.projectId;
  if (!p) throw new HttpError(400, "name the project of the items");
  c.s.app.project(p);
  return p;
}

async function putItems(c: Ctx): Promise<ExtItemIn[]> {
  const b = await json(c);
  const pid = projectOf(c, b);
  const out = setItems(c.s.app, locate(c.s.app, c.params[0]), pid, list(b.items), b.replace === true);
  c.s.app.hub.emit({ type: "ext-items", projectId: pid });
  return out;
}

export const extChatRoutes: Route[] = [
  ["GET", "/api/projects/:p/ext-items", (c): ExtItem[] => {
    const pid = c.params[0];
    inProject(c.s.app, c.actor, pid);
    const thread = c.url.searchParams.get("thread") || (c.actor.kind === "agent" ? c.actor.threadId ?? null : null);
    return itemsOf(c.s.app, visibleLocs(c.s.app, personOf(c.s.app, c.actor), pid, thread), pid);
  }],
  ["POST", "/api/extensions/:key/items", putItems],
  ["DELETE", "/api/extensions/:key/items/:id", (c): Ok => {
    const pid = projectOf(c);
    removeItem(c.s.app, locate(c.s.app, c.params[0]), pid, c.params[1]);
    c.s.app.hub.emit({ type: "ext-items", projectId: pid });
    return { ok: true };
  }],
  ["GET", "/api/artifacts/:a/site", (c): { url: string; entry: string | null } => siteOf(c.s.app, c.params[0])],
];

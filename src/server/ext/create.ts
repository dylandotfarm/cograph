/**
 * Make an extension, and remove one.
 *
 * A new extension starts as a skeleton: a manifest and one panel that shows
 * the context it gets. The agent writes the rest. A user or fleet extension
 * goes in the folder of the server at once. A project extension goes in the
 * worktree of a thread, and lands with `cograph change` and the merge queue.
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { App, Actor } from "../app.js";
import { HttpError, PKG_ROOT } from "../app.js";
import { now, type ExtensionRow } from "../db.js";
import { API_VERSION, type ExtManifest } from "../../api/extensions.js";
import { homeExtDir, isExtName, locate, personOf, touch, type ExtLoc } from "./registry.js";

/** The type file of the SDK of the panels, for `// @ts-check` in the editor of an agent. */
export const SDK_TYPES = join(PKG_ROOT, "web", "ext-sdk", "cograph.d.ts");

function skeletonPanel(title: string): string {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<link rel="stylesheet" href="/ext-sdk/cograph.css">
<script src="/ext-sdk/cograph.js"></script>
</head>
<body>
<div class="box">
  <div class="box-title">${title.replace(/[<&]/g, "")}</div>
  <div id="out" class="dim">loading…</div>
</div>
<script src="panel.js"></script>
</body>
</html>
`;
}

const SKELETON_JS = `// @ts-check
/// <reference path="${SDK_TYPES}" />
// The panel runs in a sandboxed frame. \`cograph\` is the SDK: read \`cograph ext guide\`.
(async () => {
  const ctx = await cograph.ready;
  const out = document.getElementById("out");
  if (!out) return;
  out.textContent = \`\${ctx.project ? ctx.project.name : "no project"}\${ctx.thread ? \` · \${ctx.thread.title}\` : ""}\`;
})();
`;

function writeSkeleton(dir: string, name: string, title: string, description: string) {
  mkdirSync(dir, { recursive: true });
  const m: ExtManifest = {
    name, title, description: description || "TODO: one line on what the extension does", apiVersion: API_VERSION,
    panels: [{ id: "main", title: title.slice(0, 24), entry: "panel.html", where: ["project", "thread"] }],
  };
  writeFileSync(join(dir, "extension.json"), JSON.stringify(m, null, 2) + "\n");
  writeFileSync(join(dir, "panel.html"), skeletonPanel(title));
  writeFileSync(join(dir, "panel.js"), SKELETON_JS);
}

export interface NewExtInput {
  name: string;
  scope: "user" | "fleet" | "project";
  title?: string;
  description?: string;
  /** For a project extension made by a person or the project agent: the thread whose worktree gets it. */
  threadId?: string;
}

/** The thread of a new project extension: the thread of an agent, or the thread that the input names. */
function threadFor(app: App, actor: Actor, threadId?: string) {
  const id = actor.kind === "agent" && actor.threadId ? actor.threadId : threadId;
  if (!id) throw new HttpError(400, "a project extension is made in a thread: run `cograph ext new` from the agent of a thread, or name the thread");
  const t = app.thread(id);
  if (!existsSync(t.worktree)) throw new HttpError(409, "the thread has no worktree");
  return t;
}

/** Make the folder of a new extension, or give the folder of the extension that has the name. */
export function newExt(app: App, actor: Actor, input: NewExtInput): { loc: ExtLoc; existed: boolean } {
  const { name } = input;
  if (!isExtName(name)) throw new HttpError(400, `"${name}" cannot be the name of an extension: use lower-case letters, digits and "-"`);
  const title = input.title?.trim() || name;
  if (input.scope === "project") {
    const t = threadFor(app, actor, input.threadId);
    const dir = join(t.worktree, "extensions", name);
    const existed = existsSync(join(dir, "extension.json"));
    if (!existed) writeSkeleton(dir, name, title, input.description ?? "");
    app.hub.emit({ type: "extensions", projectId: t.project_id, threadId: t.id, name });
    return { loc: locate(app, `t.${t.id}.${name}`), existed };
  }
  const owner = personOf(app, actor);
  if (!owner) throw new HttpError(400, "a user extension needs an owner: a person, or the agent of a thread that a person made");
  const row = app.db.get<ExtensionRow>("SELECT * FROM extensions WHERE name = ?", name);
  if (row) {
    // The names of user and fleet extensions are one list for the server: never give the folder of another person.
    if (row.owner_id !== owner) {
      const by = app.db.get<{ name: string }>("SELECT name FROM users WHERE id = ?", row.owner_id)?.name ?? "another person";
      throw new HttpError(409, `the extension "${name}" is ${by}'s: choose a different name, or ask for a share of ${by}'s extension (\`cograph ext share\`, or the tool extension_share)`);
    }
    if (row.scope !== input.scope) throw new HttpError(409, `the extension "${name}" is a ${row.scope} extension; change its scope (\`cograph ext scope\`, or the tool extension_scope), or choose a different name`);
    return { loc: locate(app, `h.${name}`), existed: true };
  }
  writeSkeleton(join(homeExtDir(app), name), name, title, input.description ?? "");
  app.db.insert("extensions", { name, scope: input.scope, owner_id: owner, created: now(), updated: now() });
  touch(app, name);
  return { loc: locate(app, `h.${name}`), existed: false };
}

/** Remove a user or fleet extension: its folder and its rows. Only its owner removes it. A project extension goes with a change in a thread. */
export function deleteExt(app: App, actor: Actor, name: string) {
  const loc = locate(app, `h.${name}`);
  if (loc.row && loc.row.owner_id !== personOf(app, actor)) throw new HttpError(403, `the extension "${name}" is not yours: only its owner removes it`);
  rmSync(loc.dir, { recursive: true, force: true });
  app.db.run("DELETE FROM extensions WHERE name = ?", name);
  app.db.run("DELETE FROM extension_users WHERE name = ?", name);
  app.db.run("DELETE FROM settings WHERE key LIKE 'theme:%' AND value = ?", loc.key);
  app.hub.emit({ type: "extensions", name });
}

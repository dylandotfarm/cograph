/**
 * The tools of the project agent for extensions. The project agent makes
 * user and fleet extensions itself, in the folder of the server, for the
 * person who asks. A project extension lands through a thread, as other
 * work of the project, so for one the project agent makes a thread of the
 * kind "extension".
 */
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { App, Actor } from "../app.js";
import { HttpError, PKG_ROOT } from "../app.js";
import type { ExtInfo } from "../../api/extensions.js";
import { allLocs, extInfo, setExtScope, setTheme, shareExt, unshareExt, visibleLocs, type ExtLoc } from "./registry.js";
import { deleteExt, newExt, SDK_TYPES } from "./create.js";
import { runCheck } from "./check.js";
import { readLog } from "./logs.js";
import { runAction } from "./actions.js";
import { append as appendRoom, listRooms, peers, room, send as sendRoom } from "./rooms.js";
import { hostUrl, shootPanel } from "../../node/panelshot.js";

/** The guide to write an extension, for the agents. */
export const GUIDE = join(PKG_ROOT, "web", "ext-sdk", "GUIDE.md");

export interface ExtToolCtx {
  app: App;
  projectId: string;
  asker: Actor;
  /** The folder where the project agent writes files. */
  scratch: string;
}

type Answer = (f: () => unknown) => Promise<{ content: { type: "text"; text: string }[]; isError?: boolean }>;

/** A short row of an extension for the agent. */
function row(e: ExtInfo) {
  const m = e.manifest;
  return {
    name: e.name, key: e.key, scope: e.scope, title: e.title, description: e.description, owner: e.owner, users: e.users, dir: e.dir, ok: e.ok,
    problems: e.problems, panels: (m?.panels ?? []).map((p) => p.id), actions: Object.keys(m?.actions ?? {}), skills: !!m?.skills, theme: !!m?.theme,
  };
}

/** The extension with the name: a user or fleet extension, or an extension of main of the project. */
function byName(c: ExtToolCtx, name: string): ExtLoc {
  const hit = allLocs(c.app).find((l) => l.name === name && (l.scope !== "project" || l.projectId === c.projectId))
    ?? allLocs(c.app).find((l) => l.name === name);
  if (!hit) throw new HttpError(404, `no extension "${name}" on the server`);
  return hit;
}

/** A login of the person who asks, for a picture of a panel and for an action. The server keeps one for each person, also after a restart. */
function loginOf(c: ExtToolCtx): string {
  const uid = c.asker.userId;
  if (!uid) throw new HttpError(400, "the project agent acts for a person, and this message has none");
  const key = `agentlogin:${uid}`;
  const kept = c.app.db.get<{ value: string }>("SELECT value FROM settings WHERE key = ?", key)?.value;
  if (kept && c.app.actorFor(kept)) return kept;
  const t = c.app.login(uid);
  c.app.db.run("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", key, t);
  return t;
}

async function shot(c: ExtToolCtx, name: string, panel?: string): Promise<{ png: string }> {
  const loc = byName(c, name);
  const info = extInfo(c.app, loc);
  const id = panel ?? info.manifest?.panels?.[0]?.id;
  if (!id) throw new HttpError(400, `the extension "${name}" has no panel`);
  const png = join(c.scratch, "shots", `${name}-${id}-${Date.now()}.png`);
  mkdirSync(join(c.scratch, "shots"), { recursive: true });
  await shootPanel({ url: hostUrl(`http://127.0.0.1:${c.app.config.port}`, loginOf(c), loc.key, { panel: id, project: c.projectId }), out: png, width: 1200, height: 800, waitMs: 4000 });
  return { png };
}

function roomTool(c: ExtToolCtx, o: { name: string; room?: string; append?: unknown; send?: unknown }) {
  const loc = byName(c, o.name);
  if (!o.room) return listRooms(c.app, loc, c.projectId);
  const r = room(c.app, loc, c.projectId, o.room);
  if (o.append !== undefined) return appendRoom(r, "project agent", o.append);
  if (o.send !== undefined) { sendRoom(r, o.send, null, "project agent"); return { sent: true }; }
  return { log: r.log.slice(-200), seq: r.seq, peers: peers(r) };
}

/** The tools for extensions. `answer` turns the value or the error of a function into the answer of a tool. */
export function extensionTools(c: ExtToolCtx, answer: Answer) {
  const { app } = c;
  const name = z.string().describe("the name of the extension");
  return [
    tool("extensions_list", "The extensions that the person sees in this project, or with all: true each extension of the server (also the user extensions of other people). Each has its name, scope, owner, people, folder, panels, actions, skills, theme and problems.", { all: z.boolean().optional() },
      ({ all }) => answer(() => (all ? allLocs(app) : visibleLocs(app, c.asker.userId ?? null, c.projectId, null)).map((l) => row(extInfo(app, l))))),
    tool("extension_new", `Make the folder of a new user or fleet extension, with a skeleton panel, for the person who asks. Read the guide first: ${GUIDE}. The types of the panel SDK are in ${SDK_TYPES}.`, {
      name, scope: z.enum(["user", "fleet"]), title: z.string().optional(), description: z.string().describe("one line: what it does and when to use it"),
    }, (o) => answer(() => { const r = newExt(app, c.asker, o); return { ...row(extInfo(app, r.loc)), existed: r.existed }; })),
    tool("extension_check", "Check an extension (the manifest, the files, the skills, the theme, and each script with node --check), and load its panels again in each browser. Run it after each change.", { name },
      ({ name: n }) => answer(() => runCheck(app, byName(c, n), "project agent"))),
    tool("extension_shot", "Take a picture of a panel as the person sees it, and give the path of the PNG. Read the PNG to look at the panel.", { name, panel: z.string().optional() },
      ({ name: n, panel }) => answer(() => shot(c, n, panel))),
    tool("extension_logs", "The log of an extension: the errors of its panels in the browsers of people, the lines that they log, the output of its actions, and the problems of the last check.", { name, last: z.number().int().optional() },
      ({ name: n, last }) => answer(() => readLog(byName(c, n), last ?? 50))),
    tool("extension_run", "Run an action of an extension as the person who asks, and wait for it.", { name, action: z.string(), input: z.record(z.string(), z.unknown()).optional(), thread: z.string().optional().describe("the id of a thread, for an action that works on a thread") },
      ({ name: n, action, input, thread }) => answer(() => runAction(app, byName(c, n), action, input ?? {}, { projectId: c.projectId, threadId: thread ?? null, token: loginOf(c) }, c.asker))),
    tool("extension_share", "Show a user extension to one more person of the fleet, or (remove: true) stop that. Use it when a person asks for an extension that another person made.", { name, user: z.string().describe("the name of the client"), remove: z.boolean().optional() },
      ({ name: n, user, remove }) => answer(() => row(extInfo(app, remove ? unshareExt(app, n, user) : shareExt(app, n, user))))),
    tool("extension_scope", "Make a user extension a fleet extension (each person sees it), or the reverse.", { name, scope: z.enum(["user", "fleet"]) },
      ({ name: n, scope }) => answer(() => row(extInfo(app, setExtScope(app, n, scope))))),
    tool("extension_theme", "Use the theme of an extension for the person who asks, or (no name) go back to the colors of cograph.", { name: name.optional() },
      ({ name: n }) => answer(() => { setTheme(app, c.asker.userId ?? "", n ? byName(c, n).key : null); return { theme: n ?? null }; })),
    tool("extension_room", "Read a room of an extension in this project (its log and the people in it), or with append or send write to it: each person with the room open sees it at once. With no room, list the rooms.", {
      name, room: z.string().optional(), append: z.unknown().optional().describe("an entry for the log"), send: z.unknown().optional().describe("a message that is not kept"),
    }, (o) => answer(() => roomTool(c, o))),
    tool("extension_remove", "Remove a user or fleet extension: its folder and its people. Only when a person asks. This cannot be undone.", { name },
      ({ name: n }) => answer(() => { deleteExt(app, c.asker, n); return { removed: n }; })),
  ];
}

/** The part of the prompt of the project agent on extensions. */
export function extensionPrompt(): string[] {
  return [
    "",
    "## Extensions",
    `People ask you to change cograph itself: a color scheme, a panel for a task, an action, a tool for the agents. Do it with an extension, never by a change to the code of cograph: the person keeps the extension when cograph updates. Read the guide before you write one: ${GUIDE}.`,
    "The scope says who sees an extension:",
    "- user: the person who asks, and the people they share it with. Use it when a person asks for something for themselves (\"I need a panel to…\", \"change my colors\"). Make it with extension_new, and write the files in the folder that it gives.",
    "- project: each person of this project. Use it when a person asks for the team or the project. It lands through the merge queue: make a thread of the kind \"extension\" with make_thread, and give its agent the request and the scope.",
    "- fleet: each person on the server. Use it only when a person asks for that.",
    "When a person names no scope and the request does not make it clear, use user.",
    "After each change, run extension_check, then extension_shot, and read the PNG. Fix what is wrong before you answer. extension_logs has the errors of a panel in the browsers of people.",
    "When a person asks whether somebody made an extension for something, call extensions_list with all: true, compare the descriptions with the request, and say what you found and who made it. To give it to the person, use extension_share.",
  ];
}

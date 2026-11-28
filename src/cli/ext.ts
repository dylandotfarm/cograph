/**
 * `cograph ext`: make, check, run and share extensions of cograph.
 *
 * An agent builds an extension with these commands: `guide` prints how,
 * `new` makes the folder, `check` finds the problems and loads the panels
 * again in each browser, `shot` takes a picture of a panel, `logs` reads the
 * errors of the panels and the actions, and `run` runs an action.
 */
import * as z from "zod/mini";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ExtCatalog, ExtChecked, ExtInfo, ExtList, ExtLogLine, ExtRun, NewExt } from "../api/extensions.js";
import { Ok } from "../api/types.js";
import { hostUrl, shootPanel } from "../node/panelshot.js";
import { api, clientConfig, die } from "./api.js";
import { cmdBundle, cmdItems, cmdRoom } from "./extroom.js";

export const EXT_USAGE = `usage:
  cograph ext guide                    how to write an extension: the manifest, the panel SDK, actions, skills, themes
  cograph ext list [--all]             the extensions that this thread sees (--all: each extension of the server)
  cograph ext new <name> --scope user|fleet|project [--title T] [--description "<one line>"]
                                       make the folder of a new extension, and print it
  cograph ext check <name>             find the problems, and load its panels again in each browser
  cograph ext shot <name> [--panel ID] [-o out.png] [--size 1200x800] [--wait 4000]
                                       a picture of a panel, as a person sees it. Read the PNG to look at it
  cograph ext logs <name> [--last N]   the errors and the lines of its panels and its actions
  cograph ext run <name> <action> [--input '<json>']
                                       run an action, and print its result and its files
  cograph ext share <name> <client>    show a user extension to one more person (unshare to stop)
  cograph ext scope <name> user|fleet  who sees a user or fleet extension
  cograph ext theme <name>|off         use the theme of an extension, for the person of this thread
  cograph ext remove <name>            remove a user or fleet extension
  cograph ext room <name> [<room>] [--append '<json>' | --send '<json>' | --compact '<json>']
                                       the rooms of an extension, the log of one, or a write to it: the people
                                       with the room open see an entry at once
  cograph ext items <name> [--set '<json list>' [--replace]]
                                       the items that the extension gives to the @ menu of the chat
  cograph ext bundle <name> <entry.js> [-o bundle.js]
                                       bundle a panel script and its npm packages into one file (esbuild)`;

export interface ExtArgs {
  words: string[];
  flags: Record<string, string | boolean | string[]>;
}

/** The folder of the cograph package: the guide and the SDK are in web/ext-sdk/. */
const PKG_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

/** The view of the command: the project and the thread of the environment. The server uses the thread of an agent itself. */
function view(): string {
  const q = new URLSearchParams();
  if (process.env.COGRAPH_PROJECT_ID) q.set("project", process.env.COGRAPH_PROJECT_ID);
  if (process.env.COGRAPH_THREAD_ID) q.set("thread", process.env.COGRAPH_THREAD_ID);
  const s = q.toString();
  return s ? `?${s}` : "";
}

/** The extension with the name: the one of this view first (a project extension of this worktree), then any on the server. */
async function find(name: string | undefined): Promise<ExtInfo> {
  if (!name) die(EXT_USAGE);
  const mine = await api("GET", `/api/extensions${view()}`, ExtList);
  const hit = mine.extensions.find((e) => e.name === name);
  if (hit) return hit;
  const all = await api("GET", "/api/extensions/all", ExtCatalog);
  const any = all.extensions.find((e) => e.name === name);
  if (!any) die(`no extension "${name}". Run \`cograph ext list --all\`.`);
  return any;
}

function line(e: ExtInfo): string {
  const m = e.manifest;
  const what = [
    ...(m?.panels ?? []).map((p) => `panel ${p.id}`), ...Object.keys(m?.actions ?? {}).map((a) => `action ${a}`),
    ...(m?.skills ? ["skills"] : []), ...(m?.theme ? ["theme"] : []),
  ].join(", ");
  const people = e.scope === "user" ? ` (${[e.owner, ...e.users].join(", ")})` : e.scope === "fleet" ? ` (by ${e.owner})` : "";
  return `${e.ok ? " " : "✕"} ${e.name} [${e.scope}${people}] ${e.description}\n    ${what || "nothing yet"}\n    ${e.dir}`;
}

async function list(all: boolean): Promise<number> {
  const r = all ? await api("GET", "/api/extensions/all", ExtCatalog) : await api("GET", `/api/extensions${view()}`, ExtList);
  if (!r.extensions.length) console.log(all ? "the server has no extensions" : "this thread sees no extensions");
  for (const e of r.extensions) console.log(line(e));
  return 0;
}

async function create(a: ExtArgs): Promise<number> {
  const name = a.words[1];
  const scope = str(a.flags.scope);
  if (!name || !scope) die(EXT_USAGE);
  const r = await api("POST", "/api/extensions/new", NewExt, { name, scope, title: str(a.flags.title), description: str(a.flags.description) });
  console.log(`${r.existed ? "the extension is there already" : "made the extension"} ${r.ext.name} (${r.ext.scope}) in\n  ${r.ext.dir}`);
  console.log(`Write it there. Read \`cograph ext guide\` first. Then run \`cograph ext check ${r.ext.name}\` and \`cograph ext shot ${r.ext.name}\`.`);
  if (r.ext.scope === "project") console.log("A project extension is part of the worktree: commit it with `cograph change`.");
  return 0;
}

async function check(name: string | undefined): Promise<number> {
  const e = await find(name);
  const r = await api("POST", `/api/extensions/${e.key}/check`, ExtChecked);
  for (const p of r.problems) console.log(`${p.level}: ${p.file}: ${p.message}`);
  console.log(r.ok ? `${e.name} is correct${r.problems.length ? " (with warnings)" : ""}; its panels load again in each browser` : `${e.name} does not load: fix the errors`);
  return r.ok ? 0 : 1;
}

async function shot(a: ExtArgs): Promise<number> {
  const e = await find(a.words[1]);
  const [w, h] = (str(a.flags.size) ?? "1200x800").split("x").map(Number);
  const panel = str(a.flags.panel) ?? e.manifest?.panels?.[0]?.id;
  if (!panel) die(`the extension "${e.name}" has no panel`);
  const out = resolve(str(a.flags.o) ?? join(process.cwd(), ".cograph", "shots", `${e.name}-${panel}.png`));
  const { url, token } = clientConfig();
  mkdirSync(dirname(out), { recursive: true });
  const project = process.env.COGRAPH_PROJECT_ID ?? (e.key.startsWith("p.") ? e.key.split(".")[1] : null);
  const page = hostUrl(url, token, e.key, { panel, project, thread: process.env.COGRAPH_THREAD_ID });
  await shootPanel({ url: page, out, width: w || 1200, height: h || 800, waitMs: Number(str(a.flags.wait) ?? 4000) })
    .catch((err: unknown) => die(err instanceof Error ? err.message : String(err)));
  console.log(`${out}\nRead the PNG to see the panel. \`cograph ext logs ${e.name}\` has its errors.`);
  return 0;
}

async function logs(a: ExtArgs): Promise<number> {
  const e = await find(a.words[1]);
  const lines = await api("GET", `/api/extensions/${e.key}/log?last=${Number(str(a.flags.last) ?? 50)}`, z.array(ExtLogLine));
  if (!lines.length) console.log("the log is empty");
  for (const l of lines) console.log(`${l.at.slice(11, 19)} ${l.level.padEnd(5)} ${l.from} ${l.by}: ${l.text}`);
  return 0;
}

async function run(a: ExtArgs): Promise<number> {
  const e = await find(a.words[1]);
  const action = a.words[2];
  if (!action) die(EXT_USAGE);
  let input: unknown = {};
  const raw = str(a.flags.input);
  if (raw) { try { input = JSON.parse(raw); } catch { die("--input is not JSON"); } }
  const r = await api("POST", `/api/extensions/${e.key}/actions/${action}`, ExtRun, { input });
  console.log(`${r.ok ? "done" : "failed"} in ${r.ms} ms`);
  console.log(JSON.stringify(r.result, null, 2));
  if (r.files.length) console.log(`files, in ${r.dir}:\n${r.files.map((f) => `  ${f}`).join("\n")}`);
  if (!r.ok) console.log(r.log);
  return r.ok ? 0 : 1;
}

async function people(a: ExtArgs): Promise<number> {
  const e = await find(a.words[1]);
  const verb = a.words[0];
  if (verb === "scope") {
    const r = await api("POST", `/api/extensions/${e.key}/scope`, ExtInfo, { scope: a.words[2] });
    console.log(line(r));
    return 0;
  }
  const user = a.words[2];
  if (!user) die(EXT_USAGE);
  console.log(line(await api("POST", `/api/extensions/${e.key}/${verb}`, ExtInfo, { user })));
  return 0;
}

export async function cmdExt(a: ExtArgs): Promise<number> {
  const verb = a.words[0];
  switch (verb) {
    case "guide": console.log(readFileSync(join(PKG_ROOT, "web", "ext-sdk", "GUIDE.md"), "utf8")); return 0;
    case "list": return list(a.flags.all === true);
    case "new": return create(a);
    case "check": return check(a.words[1]);
    case "shot": return shot(a);
    case "logs": return logs(a);
    case "run": return run(a);
    case "share": case "unshare": case "scope": return people(a);
    case "theme": {
      const name = a.words[1];
      const key = name === "off" ? null : (await find(name)).key;
      await api("POST", "/api/me/theme", Ok, { key });
      console.log(key ? `the theme of ${name} is on` : "the colors of cograph are on");
      return 0;
    }
    case "room": return cmdRoom(await find(a.words[1]), a.words[2], a.flags);
    case "items": return cmdItems(await find(a.words[1]), a.flags);
    case "bundle": return cmdBundle(await find(a.words[1]), a.words[2], a.flags);
    case "remove": { const e = await find(a.words[1]); await api("DELETE", `/api/extensions/${e.key}`, Ok); console.log(`removed ${e.name}`); return 0; }
    default: die(EXT_USAGE);
  }
}

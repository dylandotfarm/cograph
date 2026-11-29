/**
 * `cograph env`: the secrets that this thread gets, by name, and a command
 * run with them. A person also sets and removes secrets here.
 *
 *   cograph env                                   the names, and the scope of each
 *   cograph env exec -- <command>                 run a command with the secrets (for a secret set after the session started)
 *   cograph env set <NAME> --scope fleet|project|thread   (a person) the value comes on stdin
 *   cograph env rm <NAME> --scope fleet|project|thread
 */
import * as z from "zod/mini";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { Ok, SecretInfo } from "../api/types.js";
import { api, die } from "./api.js";

const USAGE = `usage:
  cograph env                          the names of the secrets of this thread, and the scope of each
  cograph env exec -- <command>        run a command with the secrets in its environment
  cograph env set <NAME> --scope fleet|project|thread   (a person) set a secret; the value comes on stdin
  cograph env rm <NAME> --scope fleet|project|thread    (a person) remove a secret`;

function view(): { project?: string; thread?: string } {
  return { project: process.env.COGRAPH_PROJECT_ID, thread: process.env.COGRAPH_THREAD_ID };
}

function query(): string {
  const q = new URLSearchParams(Object.entries(view()).filter((e): e is [string, string] => !!e[1]));
  const s = q.toString();
  return s ? `?${s}` : "";
}

export async function cmdEnv(words: string[], flags: Record<string, unknown>, rest: string[]): Promise<number> {
  const verb = words[0];
  if (!verb) {
    const list = await api("GET", `/api/secrets${query()}`, z.array(SecretInfo));
    if (!list.length) console.log("no secrets. A person sets one in the secrets box of the fleet page (click machines in the sidebar): for the fleet, the project or this thread.");
    for (const s of list) console.log(`${s.name.padEnd(28)} ${s.scope}${s.hidden ? " (a narrower scope has the same name)" : ""}, set by ${s.set_by}`);
    return 0;
  }
  if (verb === "exec") {
    if (!rest.length) die(USAGE);
    const env = await api("GET", `/api/secrets/env${query()}`, z.record(z.string(), z.string()));
    const r = spawnSync(rest[0], rest.slice(1), { stdio: "inherit", env: { ...process.env, ...env } });
    return r.status ?? 1;
  }
  const name = words[1];
  const scope = typeof flags.scope === "string" ? flags.scope : undefined;
  if (!name || !scope) die(USAGE);
  if (verb === "set") {
    const value = readFileSync(0, "utf8").replace(/\r?\n$/, "");
    await api("POST", "/api/secrets", Ok, { ...view(), scope, name, value });
    console.log(`set ${name} for the ${scope}`);
    return 0;
  }
  if (verb === "rm") { await api("POST", "/api/secrets/delete", Ok, { ...view(), scope, name }); console.log(`removed ${name} of the ${scope}`); return 0; }
  die(USAGE);
}

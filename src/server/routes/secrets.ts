/**
 * The routes of secrets. A person lists, sets and removes them; an agent
 * lists the names of its thread. Only `cograph env exec` of an agent or a
 * person gets the values, to run one command with them.
 */
import { HttpError } from "../app.js";
import type { Ok, SecretInfo } from "../../api/types.js";
import { deleteSecret, listSecrets, secretEnv, secretsIn, setSecret, type SecretScope, type SecretView } from "../secrets.js";
import { json, optString, type Ctx, type Route } from "./common.js";

/** The view of a request: the thread of an agent, or the project and the thread that a person names. */
function view(c: Ctx, b?: Record<string, unknown>): SecretView {
  if (c.actor.kind === "agent" && c.actor.threadId) return { projectId: c.s.app.thread(c.actor.threadId).project_id, threadId: c.actor.threadId };
  const threadId = optString(b?.thread) ?? (c.url.searchParams.get("thread") || null);
  const projectId = optString(b?.project) ?? (c.url.searchParams.get("project") || (threadId ? c.s.app.thread(threadId).project_id : null));
  return { projectId, threadId };
}

function scopeOf(v: unknown): SecretScope {
  if (v === "fleet" || v === "project" || v === "thread") return v;
  throw new HttpError(400, "the scope of a secret is fleet, project or thread");
}

export const secretRoutes: Route[] = [
  ["GET", "/api/secrets", (c): SecretInfo[] => listSecrets(c.s.app, view(c))],
  ["POST", "/api/secrets", async (c): Promise<Ok> => {
    const b = await json(c);
    setSecret(c.s.app, c.actor, scopeOf(b.scope), view(c, b), String(b.name ?? "").trim(), String(b.value ?? ""));
    return { ok: true };
  }],
  ["POST", "/api/secrets/delete", async (c): Promise<Ok> => {
    const b = await json(c);
    deleteSecret(c.s.app, c.actor, scopeOf(b.scope), view(c, b), String(b.name ?? ""));
    return { ok: true };
  }],
  // A check before a commit: the names of the secrets whose values are in the text. It gives no value.
  ["POST", "/api/secrets/scan", async (c): Promise<{ found: string[] }> => ({ found: secretsIn(c.s.app, String((await json(c)).text ?? "")) })],
  // The values, for `cograph env exec`: the command puts them in the environment of one process and prints none of them.
  ["GET", "/api/secrets/env", (c): Record<string, string> => secretEnv(c.s.app, view(c))],
];

/**
 * Secrets: API keys and other credentials that people keep on the server
 * for agents and actions, for example MODAL_TOKEN_ID or OPENAI_API_KEY.
 *
 * A secret belongs to the fleet, to a project, or to a thread. A narrower
 * scope wins: a thread secret goes before a project secret with the same
 * name, and a project secret goes before a fleet secret. The agents of a
 * thread, the project agent and the actions get the secrets of their scope in
 * their environment, so a script reads $NAME. Only a person sets a value. An
 * answer of the API never has a value, and the server puts [secret NAME] in
 * place of a value in each text that an agent writes to the chat.
 */
import type { App, Actor } from "./app.js";
import { HttpError } from "./app.js";
import { now } from "./db.js";
import type { SecretInfo } from "../api/types.js";

export type SecretScope = "fleet" | "project" | "thread";

const NAME_RE = /^[A-Z_][A-Z0-9_]{0,63}$/;
/** Names that cograph sets itself, or that a process needs. */
const RESERVED = /^(COGRAPH_.*|PATH|HOME|USER|SHELL|PWD|NODE_.*|LD_.*|DYLD_.*)$/;

interface Row { scope: SecretScope; scope_id: string; name: string; value: string; set_by: string; updated: string }

/** The scope and its id for a view: the fleet, a project, or a thread. */
export interface SecretView { projectId: string | null; threadId: string | null }

function rowsFor(app: App, v: SecretView): Row[] {
  const projectId = v.threadId ? app.thread(v.threadId).project_id : v.projectId;
  const out = app.db.all<Row>("SELECT * FROM secrets WHERE scope = 'fleet'");
  if (projectId) out.push(...app.db.all<Row>("SELECT * FROM secrets WHERE scope = 'project' AND scope_id = ?", projectId));
  if (v.threadId) out.push(...app.db.all<Row>("SELECT * FROM secrets WHERE scope = 'thread' AND scope_id = ?", v.threadId));
  return out;
}

const RANK: Record<SecretScope, number> = { fleet: 0, project: 1, thread: 2 };

/** The values that the agents and the actions of a view get, by name. */
export function secretEnv(app: App, v: SecretView): Record<string, string> {
  const env: Record<string, string> = {};
  const rank: Record<string, number> = {};
  for (const r of rowsFor(app, v)) {
    if ((rank[r.name] ?? -1) > RANK[r.scope]) continue;
    env[r.name] = r.value;
    rank[r.name] = RANK[r.scope];
  }
  return env;
}

/** The secrets of a view, with no values. */
export function listSecrets(app: App, v: SecretView): SecretInfo[] {
  const rows = rowsFor(app, v);
  return rows.map((r) => ({
    name: r.name, scope: r.scope, set_by: r.set_by, updated: r.updated,
    hidden: rows.some((o) => o.name === r.name && RANK[o.scope] > RANK[r.scope]),
  })).sort((a, b) => a.name.localeCompare(b.name) || RANK[b.scope] - RANK[a.scope]);
}

function scopeId(app: App, scope: SecretScope, v: SecretView): string {
  if (scope === "fleet") return "";
  if (scope === "project") {
    const p = v.projectId ?? (v.threadId ? app.thread(v.threadId).project_id : null);
    if (!p) throw new HttpError(400, "name the project of the secret");
    return app.project(p).id;
  }
  if (!v.threadId) throw new HttpError(400, "name the thread of the secret");
  return app.thread(v.threadId).id;
}

export function setSecret(app: App, actor: Actor, scope: SecretScope, v: SecretView, name: string, value: string) {
  if (actor.kind !== "person") throw new HttpError(403, "only a person sets a secret");
  if (!NAME_RE.test(name)) throw new HttpError(400, "a secret name has upper-case letters, digits and _, and starts with a letter or _ (for example MODAL_TOKEN_ID)");
  if (RESERVED.test(name)) throw new HttpError(400, `cograph sets ${name} itself`);
  if (!value || value.length > 16_384) throw new HttpError(400, "give a value of 16 KB or less");
  app.db.run("INSERT INTO secrets (scope, scope_id, name, value, set_by, updated) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (scope, scope_id, name) DO UPDATE SET value = excluded.value, set_by = excluded.set_by, updated = excluded.updated",
    scope, scopeId(app, scope, v), name, value, actor.name, now());
  forgetRedaction();
}

export function deleteSecret(app: App, actor: Actor, scope: SecretScope, v: SecretView, name: string) {
  if (actor.kind !== "person") throw new HttpError(403, "only a person removes a secret");
  app.db.run("DELETE FROM secrets WHERE scope = ? AND scope_id = ? AND name = ?", scope, scopeId(app, scope, v), name);
  forgetRedaction();
}

/** The values to take out of text, longest first, so a value that holds another goes first. */
let redaction: { value: string; name: string }[] | null = null;

function forgetRedaction() {
  redaction = null;
}

/** The text with [secret NAME] in place of each value of a secret of the server. A value of fewer than 6 characters stays: it is too short to find with no false hits. */
export function redact(app: App, text: string): string {
  redaction ??= app.db.all<Row>("SELECT name, value FROM secrets")
    .filter((r) => r.value.length >= 6).map((r) => ({ value: r.value, name: r.name }))
    .sort((a, b) => b.value.length - a.value.length);
  let out = text;
  for (const r of redaction) if (out.includes(r.value)) out = out.split(r.value).join(`[secret ${r.name}]`);
  return out;
}

/** The names of the secrets whose values are in the text. A value of fewer than 6 characters is not looked for. */
export function secretsIn(app: App, text: string): string[] {
  return [...new Set(app.db.all<Row>("SELECT name, value FROM secrets").filter((r) => r.value.length >= 6 && text.includes(r.value)).map((r) => r.name))];
}

/**
 * The schema of the answer of each route that the tests call. The server
 * tests check each answer against it, so a schema in src/api/types.ts that
 * does not match what the server sends fails a test.
 */
import * as z from "zod/mini";
import { checkAnswer } from "../src/api/check.ts";
import * as T from "../src/api/types.ts";
import { Machine, MachineUpdate, ToolRow } from "../src/api/inventory.ts";
import * as E from "../src/api/extensions.ts";

const sent = z.object({ sent: z.number() });

const ROUTES: [string, string, z.ZodMiniType][] = [
  ["GET", "/api/me", T.Me],
  ["POST", "/api/me/name", T.Client],
  ["GET", "/api/users", z.array(T.Client)],
  ["POST", "/api/join", T.Joined],
  ["GET", "/api/fleet", T.FleetInfo],
  ["POST", "/api/fleet/token", T.FleetInfo],
  ["POST", "/api/fleet/mode", T.FleetInfo],
  ["GET", "/api/workers", z.array(T.Worker)],
  ["GET", "/api/tools", z.array(ToolRow)],
  ["GET", "/api/machines", z.array(Machine)],
  ["POST", "/api/machines/:id/name", Machine],
  ["POST", "/api/machines/:id/update", MachineUpdate],
  ["POST", "/api/fleet/update", MachineUpdate],
  ["GET", "/api/projects", z.array(T.ProjectInfo)],
  ["POST", "/api/projects", T.ProjectInfo],
  ["GET", "/api/projects/:id", T.ProjectDetail],
  ["DELETE", "/api/projects/:id", T.Ok],
  ["POST", "/api/projects/:id/archive", T.Ok],
  ["GET", "/api/projects/:id/agent", T.ProjectChatLog],
  ["POST", "/api/projects/:id/agent", T.Ok],
  ["POST", "/api/projects/:id/agent/interrupt", T.Ok],
  ["GET", "/api/projects/:id/source", T.ProjectSource],
  ["GET", "/api/projects/:id/main", T.MainView],
  ["GET", "/api/projects/:id/renders", z.array(T.Render)],
  ["POST", "/api/projects/:id/renders", T.Render],
  ["GET", "/api/projects/:id/assets", z.array(T.StoreAsset)],
  ["POST", "/api/projects/:id/assets", T.Uploaded],
  ["POST", "/api/projects/:id/cleanup", z.object({ removed: z.array(z.string()) })],
  ["GET", "/api/projects/:id/notes", z.array(T.Note)],
  ["POST", "/api/projects/:id/notes", T.Note],
  ["POST", "/api/projects/:id/drawovers", T.Note],
  ["GET", "/api/projects/:id/changes", z.array(T.Change)],
  ["POST", "/api/projects/:id/changes", T.Change],
  ["GET", "/api/projects/:id/merges", z.array(T.Merge)],
  ["GET", "/api/projects/:id/artifacts", z.array(T.Artifact)],
  ["GET", "/api/projects/:id/approved", z.array(T.Approved)],
  ["GET", "/api/projects/:id/threads", z.array(T.Thread)],
  ["POST", "/api/projects/:id/threads", T.Thread],
  ["POST", "/api/projects/:id/boards/:id/approve", T.BoardApproved],
  ["POST", "/api/projects/:id/boards/:id/send-notes", sent],
  ["POST", "/api/projects/:id/boards/:id/shots", z.object({ threads: z.array(T.Thread) })],
  ["GET", "/api/renders/:id", T.Render],
  ["GET", "/api/renders/:id/wait", T.RenderWait],
  ["GET", "/api/renders/:id/changes", T.RenderChanges],
  ["POST", "/api/renders/:id/approve", T.RenderApproved],
  ["POST", "/api/renders/:id/send-notes", sent],
  ["POST", "/api/renders/:id/cancel", T.Ok],
  ["POST", "/api/notes/:id/status", T.Note],
  ["GET", "/api/drawovers/:id", T.Drawover],
  ["GET", "/api/fonts", z.array(T.FontFace)],
  ["GET", "/api/skills", T.SkillList],
  ["POST", "/api/skills/find", T.SkillsFound],
  ["POST", "/api/skills/scout", T.ScoutFound],
  ["POST", "/api/skills/new", T.NewSkill],
  ["GET", "/api/skills/:id", T.SkillDoc],
  ["POST", "/api/skills/:id/promote", T.NewSkill],
  ["POST", "/api/skills/:id/submit", T.LibraryChange],
  ["GET", "/api/library/changes", z.array(T.LibraryChange)],
  ["POST", "/api/library/changes/:id/approve", T.LibraryChange],
  ["POST", "/api/library/changes/:id/drop", T.LibraryChange],
  ["GET", "/api/threads/:id", T.ThreadDetail],
  ["GET", "/api/threads/:id/items", z.array(T.Item)],
  ["GET", "/api/threads/:id/diff", T.ThreadDiff],
  ["POST", "/api/threads/:id/messages", T.Ok],
  ["POST", "/api/threads/:id/archive", T.Ok],
  ["POST", "/api/threads/:id/settle", T.Merging],
  ["POST", "/api/threads/:id/approve", T.Merging],
  ["POST", "/api/threads/:id/rename", T.Thread],
  ["POST", "/api/threads/:id/ask", T.Ok],
  ["GET", "/api/threads/:id/wait", T.ThreadWait],
  ["POST", "/api/threads/:id/feedback", T.FeedbackSent],
  ["POST", "/api/threads/:id/materialize", T.Materialized],
  ["POST", "/api/threads/:id/give-asset", z.object({ path: z.string() })],
  ["GET", "/api/threads/:id/space", z.array(T.SpaceCard)],
  ["POST", "/api/threads/:id/space", T.SpaceItem],
  ["POST", "/api/threads/:id/space/file", T.SpaceItem],
  ["POST", "/api/threads/:id/artifacts", T.Artifact],
  ["PATCH", "/api/space/:id", T.SpaceItem],
  ["DELETE", "/api/space/:id", T.Ok],
  ["DELETE", "/api/artifacts/:id", T.Ok],
  ["POST", "/api/merges/:id/retry", T.Ok],
  ["POST", "/api/threads/:id/sync", z.object({ ok: z.boolean(), output: z.string() })],
  ["POST", "/api/worker/claim", T.WorkerClaim],
  ["POST", "/api/worker/updated", T.Ok],
  ["POST", "/api/worker/progress/:id", z.object({ cancel: z.boolean() })],
  ["PUT", "/api/worker/result/:id", T.Ok],
  ["POST", "/api/worker/fail/:id", T.Ok],
  ["GET", "/api/extensions", E.ExtList],
  ["GET", "/api/extensions/all", E.ExtCatalog],
  ["POST", "/api/extensions/new", E.NewExt],
  ["GET", "/api/extensions/:id", E.ExtInfo],
  ["DELETE", "/api/extensions/:id", T.Ok],
  ["POST", "/api/extensions/:id/check", E.ExtChecked],
  ["POST", "/api/extensions/:id/share", E.ExtInfo],
  ["POST", "/api/extensions/:id/unshare", E.ExtInfo],
  ["POST", "/api/extensions/:id/scope", E.ExtInfo],
  ["POST", "/api/extensions/:id/actions/:id", E.ExtRun],
  ["GET", "/api/extensions/:id/log", z.array(E.ExtLogLine)],
  ["POST", "/api/extensions/:id/log", T.Ok],
  ["GET", "/api/extensions/:id/data", z.object({ value: z.unknown() })],
  ["POST", "/api/extensions/:id/data", T.Ok],
  ["POST", "/api/me/theme", T.Ok],
  ["POST", "/api/threads/:id/files", z.object({ path: z.string(), change: z.nullable(T.Change) })],
  ["GET", "/api/extensions/:id/rooms", z.array(E.RoomInfo)],
  ["GET", "/api/extensions/:id/rooms/:id", E.RoomState],
  ["POST", "/api/extensions/:id/rooms/:id/append", E.RoomEntryOut],
  ["POST", "/api/extensions/:id/rooms/:id/send", T.Ok],
  ["POST", "/api/extensions/:id/rooms/:id/compact", E.RoomEntryOut],
  ["DELETE", "/api/extensions/:id/rooms/:id", T.Ok],
  ["POST", "/api/extensions/:id/items", z.array(E.ExtItemIn)],
  ["DELETE", "/api/extensions/:id/items/:id", T.Ok],
  ["GET", "/api/projects/:id/ext-items", z.array(E.ExtItem)],
  ["GET", "/api/secrets", z.array(T.SecretInfo)],
  ["POST", "/api/secrets", T.Ok],
  ["POST", "/api/secrets/delete", T.Ok],
  ["POST", "/api/secrets/scan", z.object({ found: z.array(z.string()) })],
  ["GET", "/api/secrets/env", z.record(z.string(), z.string())],
  ["GET", "/api/artifacts/:id/site", z.object({ url: z.string(), entry: z.nullable(z.string()) })],
];

const patterns = ROUTES.map(([method, path, schema]) => ({
  method,
  re: new RegExp("^" + path.replace(/:id/g, "[^/]+") + "$"),
  schema,
}));

/** The problem of an answer of the API, or null when the answer matches the schema of its route. */
export function contractProblem(method: string, path: string, data: unknown): string | null {
  const route = patterns.find((p) => p.method === method && p.re.test(path.split("?")[0] ?? path));
  if (!route) return `${method} ${path} has no schema in test/contract.ts`;
  const r = checkAnswer(route.schema, data);
  return r.ok ? null : `${method} ${path}: ${r.problem}`;
}

/** The problem of an event of the hub, as the WebSocket sends it, or null. */
export function eventProblem(e: unknown): string | null {
  const r = checkAnswer(T.ServerEvent, JSON.parse(JSON.stringify(e)));
  return r.ok ? null : `the event ${JSON.stringify(e).slice(0, 120)}: ${r.problem}`;
}

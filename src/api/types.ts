/**
 * The JSON that the HTTP API sends, and the events that the WebSocket sends.
 *
 * Each shape is a zod schema, and its type has the same name and comes from
 * the schema. The server uses the types. The browser and the command line
 * give the schema to api(), which checks each answer against it.
 *
 * The server and the browser both use this module, so it imports nothing
 * from Node. A field that the server stores as JSON text arrives here as its
 * parsed value.
 */
import * as z from "zod/mini";
import { isShape, type Shape as ShapeType } from "../format/annotate.js";
import type { Project as ProjectType } from "../format/types.js";

const str = z.string();
const num = z.number();
const bool = z.boolean();
const strOrNull = z.nullable(z.string());
const numOrNull = z.nullable(z.number());
const point = z.tuple([z.number(), z.number()]);
const isObject = (v: unknown) => typeof v === "object" && v !== null && !Array.isArray(v);

// ------------------------------------------------------------ the format, from src/format

/** A project of the format. src/format/validate.ts checks it; here it must be an object. */
export const Project = z.custom<ProjectType>(isObject);
export const Shape = z.custom<ShapeType>(isShape);
export const Rate = point;

export const Problem = z.object({ file: str, message: str, level: z.enum(["error", "warning"]) });
export type Problem = z.infer<typeof Problem>;

// ------------------------------------------------------------ the words of the rows

export const ThreadKind = z.enum(["general", "script", "board", "shot", "sequence", "sound", "edit", "merge", "skill", "extension"]);
export type ThreadKind = z.infer<typeof ThreadKind>;
/** What the agent of a thread does now. */
/** "done": the last turn ended. "question": the last turn ended with a question for a person (`cograph ask`). */
export const ThreadStatus = z.enum(["idle", "starting", "running", "done", "question", "error"]);
export type ThreadStatus = z.infer<typeof ThreadStatus>;
/** Where a thread is in its life. A settled thread is "approved" until its branch merges. */
export const ThreadState = z.enum(["active", "approved", "merged", "archived"]);
export type ThreadState = z.infer<typeof ThreadState>;
export const RenderStatus = z.enum(["queued", "rendering", "done", "failed", "cancelled"]);
export type RenderStatus = z.infer<typeof RenderStatus>;
export const RenderReview = z.enum(["none", "pending", "agent-review", "agent-changes", "changes", "ready", "approved"]);
export type RenderReview = z.infer<typeof RenderReview>;
/** "draft" waits in the composer; "reply" is the status of each reply. */
export const NoteStatus = z.enum(["open", "sent", "resolved", "addressed", "draft", "reply"]);
export type NoteStatus = z.infer<typeof NoteStatus>;
export const MergeStatus = z.enum(["queued", "merging", "merged", "failed", "conflict", "nothing"]);
export type MergeStatus = z.infer<typeof MergeStatus>;
export const Decision = z.enum(["approve", "changes", "unclear"]);
export type Decision = z.infer<typeof Decision>;
export const AuthorKind = z.enum(["person", "agent"]);
export type AuthorKind = z.infer<typeof AuthorKind>;
export const SpaceItemKind = z.enum(["render", "media", "board", "preview", "text"]);
export type SpaceItemKind = z.infer<typeof SpaceItemKind>;
export const ChangeKind = z.enum(["edit", "import", "merge"]);
export type ChangeKind = z.infer<typeof ChangeKind>;
export const ServeMode = z.enum(["localhost", "lan", "tailscale"]);
export type ServeMode = z.infer<typeof ServeMode>;
export const MediaClass = z.enum(["image", "video", "audio", "file"]);
export type MediaClass = z.infer<typeof MediaClass>;

// ------------------------------------------------------------ clients and the fleet

export const Actor = z.object({
  /** A person, or the agent of a thread. */
  kind: AuthorKind,
  name: str,
  userId: z.optional(str),
  threadId: z.optional(str),
});
export type Actor = z.infer<typeof Actor>;

/** GET /api/me: the actor of the token, and the server. */
export const Me = z.extend(Actor, {
  /** The host name that identifies this client in the fleet. */
  host: strOrNull,
  /** `commit` is the commit of cograph that the server runs, or null when it is not a git checkout. */
  server: z.object({ agents: bool, autoReview: bool, version: str, host: str, commit: z.optional(strOrNull) }),
});
export type Me = z.infer<typeof Me>;

/** A machine of the fleet, as GET /api/users lists it. */
export const Client = z.object({ id: str, name: str, host: strOrNull, created: str });
export type Client = z.infer<typeof Client>;

/** POST /api/join. */
export const Joined = z.object({ id: str, name: str, token: str });
export type Joined = z.infer<typeof Joined>;

export const Tailscale = z.object({ running: bool, ip: strOrNull, dnsName: strOrNull, error: z.optional(str) });
export type Tailscale = z.infer<typeof Tailscale>;

/** GET /api/fleet: what the fleet panel shows. */
export const FleetInfo = z.object({
  mode: z.enum(["localhost", "lan", "tailscale", "custom"]),
  url: str,
  token: str,
  listening: z.array(str),
  lan: strOrNull,
  tailscale: Tailscale,
  /** The address that the QR code holds. */
  join: str,
  commands: z.object({ web: str, worker: str, terminal: str }),
});
export type FleetInfo = z.infer<typeof FleetInfo>;

/** A message of the chat of a project agent. A "result" ends a turn: `ok`, and the time and the cost of the turn. */
export const ProjectMessage = z.object({
  seq: num,
  project_id: str,
  kind: z.enum(["user", "assistant", "tool", "error", "result"]),
  author: strOrNull,
  data: z.object({
    text: z.optional(str), name: z.optional(str), summary: z.optional(str),
    ok: z.optional(bool), durationMs: z.optional(num), costUsd: z.optional(num),
    /** The seq of the message of the person that the turn answers. Rows from before this field have none. */
    of: z.optional(num),
  }),
  created: str,
});
export type ProjectMessage = z.infer<typeof ProjectMessage>;

/** GET /api/projects/:p/agent: the chat of the project agent, and whether it works now. */
export const ProjectChatLog = z.object({ messages: z.array(ProjectMessage), busy: bool });
export type ProjectChatLog = z.infer<typeof ProjectChatLog>;

/** A remote render worker, from GET /api/workers. */
export const Worker = z.object({ id: str, name: str, info: z.record(z.string(), z.unknown()), last_seen: str });
export type Worker = z.infer<typeof Worker>;

// ------------------------------------------------------------ projects and threads

export const ThreadMeta = z.looseObject({
  /** "<board>/<frame>" for a shot thread that started from a board frame. */
  boardFrame: z.optional(str),
  /** The merge that a merge thread is for. */
  mergeOf: z.optional(str),
  branch: z.optional(str),
});
export type ThreadMeta = z.infer<typeof ThreadMeta>;

/** A thread. The server never sends its token. */
export const Thread = z.object({
  id: str,
  project_id: str,
  title: str,
  kind: ThreadKind,
  branch: str,
  worktree: str,
  base: str,
  status: ThreadStatus,
  state: ThreadState,
  session_id: strOrNull,
  target: strOrNull,
  model: strOrNull,
  created_by: strOrNull,
  created: str,
  updated: str,
  auto_rounds: num,
  /** The commits on main that the branch does not have. */
  behind: num,
  meta: ThreadMeta,
});
export type Thread = z.infer<typeof Thread>;

/** A project, as GET /api/projects lists it. */
export const ProjectInfo = z.object({
  id: str,
  name: str,
  repo: str,
  created: str,
  created_by: strOrNull,
  /** 1 when a person archived the project. */
  archived: num,
});
export type ProjectInfo = z.infer<typeof ProjectInfo>;

/** GET /api/projects/:p. */
export const ProjectDetail = z.extend(ProjectInfo, { threads: z.array(Thread) });
export type ProjectDetail = z.infer<typeof ProjectDetail>;

/** GET /api/projects/:p/source. */
export const ProjectSource = z.object({ project: Project, problems: z.array(Problem), sha: strOrNull });
export type ProjectSource = z.infer<typeof ProjectSource>;

/** GET /api/threads/:t: the thread, and the number of messages that wait for its agent. */
export const ThreadDetail = z.extend(Thread, { queue: num });
export type ThreadDetail = z.infer<typeof ThreadDetail>;

/** GET /api/threads/:t/diff. */
export const ThreadDiff = z.object({ stat: str, patch: str, dirty: str, log: str });
export type ThreadDiff = z.infer<typeof ThreadDiff>;

/** A chip in the chat: a drawover, a card of the space, or a file. */
export const Chip = z.object({ kind: z.enum(["drawover", "item", "file"]), id: str, label: str });
export type Chip = z.infer<typeof Chip>;

// ------------------------------------------------------------ renders

export const CheckStatus = z.enum(["pass", "warn", "fail", "info"]);
export type CheckStatus = z.infer<typeof CheckStatus>;

export const Check = z.object({
  id: str,
  title: str,
  status: CheckStatus,
  detail: str,
  /** Frame ranges [first, last] that the check found, for markers on the timeline. */
  ranges: z.optional(z.array(point)),
});
export type Check = z.infer<typeof Check>;

/** The result of the automated checks of a render: checks.json. */
export const Checks = z.object({ status: CheckStatus, checks: z.array(Check) });
export type Checks = z.infer<typeof Checks>;

/** The size and the length of a review package. */
export const RenderInfo = z.object({
  frames: num,
  width: num,
  height: num,
  proxyWidth: num,
  proxyHeight: num,
  rate: Rate,
  hasAudio: bool,
  seconds: num,
});
export type RenderInfo = z.infer<typeof RenderInfo>;

export const Render = z.object({
  id: str,
  project_id: str,
  thread_id: strOrNull,
  /** A render target, or "file:<name>" for a video or a sound file in a space. */
  target: str,
  commit_sha: strOrNull,
  /** Null for a draft. */
  version: numOrNull,
  draft: bool,
  status: RenderStatus,
  progress: num,
  review: RenderReview,
  checks: z.nullable(Checks),
  info: z.nullable(RenderInfo),
  error: strOrNull,
  worker: strOrNull,
  requested_by: strOrNull,
  created: str,
  finished: strOrNull,
  /** The hash of the file of a "file:" render. */
  source: strOrNull,
});
export type Render = z.infer<typeof Render>;

/** A render as the database holds it: checks and info are JSON text, and draft is 0 or 1. POST /api/renders/:r/approve sends this form. */
export const StoredRender = z.extend(z.omit(Render, { checks: true, info: true, draft: true }), {
  checks: strOrNull,
  info: strOrNull,
  draft: num,
});
export type StoredRender = z.infer<typeof StoredRender>;

/**
 * GET /api/renders/:r/wait. `key` changes when the render changes. With
 * `?thread=<id>`, `message` is true when the wait ended because a message to
 * that thread waits for its agent.
 */
export const RenderWait = z.object({ render: Render, key: str, message: z.optional(bool) });
export type RenderWait = z.infer<typeof RenderWait>;

/**
 * GET /api/threads/:t/wait?ms=N[&render=<id>]: the wait of the agent of a
 * thread. It ends when a message to the thread waits ("message"), when the
 * render ends ("done"), or after the time ("time"). `render` is the render
 * when the request names one.
 */
export const ThreadWait = z.object({ reason: z.enum(["message", "done", "time"]), render: z.nullable(Render) });
export type ThreadWait = z.infer<typeof ThreadWait>;

/** GET /api/projects/:p/main: for each target, the render of the commit of main and the last approved render. */
export const MainView = z.object({
  head: str,
  targets: z.array(z.object({ target: str, current: z.nullable(Render), approved: z.nullable(Render) })),
});
export type MainView = z.infer<typeof MainView>;

/** A job that POST /api/worker/claim gives to a remote worker. */
export const WorkerJob = z.extend(Render, {
  compareTo: z.nullable(z.object({ renderId: str, stats: z.object({ grid: point, frames: z.array(z.array(num)) }) })),
  sourceUrl: str,
  repoHasWorktree: bool,
  project: str,
});
export type WorkerJob = z.infer<typeof WorkerJob>;

/** POST /api/worker/claim: a job, or none. `update` asks the worker to update cograph and start again. An older server sends no `update`. */
export const WorkerClaim = z.object({ job: z.nullable(WorkerJob), update: z.optional(z.boolean()) });
export type WorkerClaim = z.infer<typeof WorkerClaim>;

// ------------------------------------------------------------ the timeline of a thread

const ItemBase = z.object({ id: str, thread_id: str, seq: num, author: strOrNull, created: str });

export const UserItemData = z.object({
  text: str,
  chips: z.array(Chip),
  authorKind: AuthorKind,
  /** True while the message waits: for the end of a tool call of the turn that runs, or for the end of that turn. */
  queued: bool,
  /** True when the message joined a turn that ran: the agent read it after a tool call of that turn. */
  folded: z.optional(bool),
  images: z.array(str),
});
export type UserItemData = z.infer<typeof UserItemData>;

export const ToolItemData = z.object({
  name: str,
  summary: str,
  status: z.enum(["running", "done", "error"]),
  output: z.optional(str),
  /** The item of the subagent tool call (Task, Agent) that made this call. */
  parent: z.optional(str),
});
export type ToolItemData = z.infer<typeof ToolItemData>;

export const ResultItemData = z.object({
  ok: bool,
  durationMs: z.optional(num),
  costUsd: z.optional(num),
  turns: z.optional(num),
  error: z.optional(str),
  /** What the agent did in the turn, in a few words. A small model writes it when the turn ends. */
  summary: z.optional(str),
  /** What a group of turns did, when this turn is the last of the group so far. */
  groupSummary: z.optional(str),
  /** The key of the group that groupSummary is for, and the number of its turns. */
  groupKey: z.optional(str),
  groupTurns: z.optional(num),
});
export type ResultItemData = z.infer<typeof ResultItemData>;

/** Something that happened in the thread, in words. `event` says what. */
export const EventItemData = z.object({
  text: str,
  event: z.optional(str),
  renderId: z.optional(str),
  itemId: z.optional(str),
  mergeThreadId: z.optional(str),
  /** The title of the card that the agent put in the space. */
  title: z.optional(str),
  /** What the card is, in a few words. A small model writes it when the turn ends. */
  label: z.optional(str),
});
export type EventItemData = z.infer<typeof EventItemData>;

export const RenderItemData = z.object({
  renderId: str,
  target: str,
  version: numOrNull,
  draft: bool,
  status: RenderStatus,
  progress: z.optional(num),
  review: z.optional(RenderReview),
  /** The status of the checks. */
  checks: z.optional(z.nullable(CheckStatus)),
  error: z.optional(strOrNull),
});
export type RenderItemData = z.infer<typeof RenderItemData>;

export const ChangeItemData = z.object({
  changeId: str,
  reason: str,
  notes: z.array(str),
  files: z.array(str),
  commit: strOrNull,
  kind: ChangeKind,
  /** On the last import of a run of imports: what the small model wrote for the run, and the number of imports it read. */
  runSummary: z.optional(str),
  runSize: z.optional(num),
});
export type ChangeItemData = z.infer<typeof ChangeItemData>;

export const ReviewItemData = z.object({
  renderId: str,
  decision: Decision,
  summary: str,
  /** The number of notes of the reviewer. */
  notes: num,
});
export type ReviewItemData = z.infer<typeof ReviewItemData>;

const textData = z.object({ text: str });
/** The words of the agent. `parent` is the item of the subagent tool call that said them. */
const AssistantItemData = z.object({ text: str, parent: z.optional(str) });
const item = <K extends string, D extends z.core.SomeType>(kind: K, data: D) => z.extend(ItemBase, { kind: z.literal(kind), data });

/** An item of the timeline of a thread. The kind tells the shape of its data. */
export const Item = z.discriminatedUnion("kind", [
  item("user", UserItemData),
  item("assistant", AssistantItemData),
  item("tool", ToolItemData),
  item("result", ResultItemData),
  item("event", EventItemData),
  item("error", textData),
  item("render", RenderItemData),
  item("change", ChangeItemData),
  item("review", ReviewItemData),
]);
export type Item = z.infer<typeof Item>;

export type ItemKind = Item["kind"];
/** The data of an item of one kind. */
export type ItemData<K extends ItemKind = ItemKind> = Extract<Item, { kind: K }>["data"];

// ------------------------------------------------------------ review

export const Note = z.object({
  id: str,
  project_id: str,
  thread_id: strOrNull,
  render_id: strOrNull,
  item_id: strOrNull,
  /** "contact": the drawing is on the contact sheet of the render. */
  surface: strOrNull,
  board: strOrNull,
  board_frame: strOrNull,
  frame_in: numOrNull,
  frame_out: numOrNull,
  text: str,
  shapes: z.array(Shape),
  author: str,
  author_kind: AuthorKind,
  parent_id: strOrNull,
  status: NoteStatus,
  created: str,
});
export type Note = z.infer<typeof Note>;

export const Approval = z.object({
  id: str,
  project_id: str,
  render_id: strOrNull,
  thread_id: strOrNull,
  board: strOrNull,
  decision: Decision,
  author: str,
  author_kind: AuthorKind,
  body: strOrNull,
  created: str,
});
export type Approval = z.infer<typeof Approval>;

/** An approval by a person, as GET /api/projects/:p/approved lists it. */
export const Approved = z.object({
  id: str,
  /** "render:<id>", "board:<id>" or "thread:<id>". */
  of: strOrNull,
  label: strOrNull,
  thread_id: strOrNull,
  author: str,
  body: strOrNull,
  created: str,
});
export type Approved = z.infer<typeof Approved>;

/** POST /api/threads/:t/feedback. */
export const FeedbackSent = z.object({ notes: num, files: num });
export type FeedbackSent = z.infer<typeof FeedbackSent>;

const box = z.object({ x: num, y: num, w: num, h: num });

/** A shape of a drawover, as the agent reads it. */
export const DrawoverShape = z.object({
  index: num,
  type: z.enum(["pen", "highlight", "arrow", "box", "ellipse", "text"]),
  color: str,
  bbox: z.object({ norm: box, px: z.nullable(box) }),
  text: z.optional(str),
  from: z.optional(point),
  to: z.optional(point),
  points_to: z.optional(str),
  /** The number of points of a pen or a highlight. */
  points: z.optional(num),
  /** The frames of the contact sheet that the shape covers. */
  frames: z.optional(z.array(num)),
});
export type DrawoverShape = z.infer<typeof DrawoverShape>;

/** What a drawing is on. */
export const DrawoverSource = z.object({
  kind: z.enum(["render", "video", "image", "board-frame", "contact-sheet"]),
  renderId: z.optional(str),
  target: z.optional(str),
  version: z.optional(numOrNull),
  frameIn: z.optional(numOrNull),
  frameOut: z.optional(numOrNull),
  itemId: z.optional(strOrNull),
  itemTitle: z.optional(strOrNull),
  board: z.optional(strOrNull),
  boardFrame: z.optional(strOrNull),
  /** The full size of the source, in pixels. */
  width: num,
  height: num,
});
export type DrawoverSource = z.infer<typeof DrawoverSource>;

/** GET /api/drawovers/:n: the JSON that describes a drawover to an agent. */
export const Drawover = z.object({
  id: str,
  author: str,
  text: strOrNull,
  on: DrawoverSource,
  coordinates: str,
  shapes: z.array(DrawoverShape),
});
export type Drawover = z.infer<typeof Drawover>;

// ------------------------------------------------------------ the space of a thread

export const SpaceItemMeta = z.looseObject({
  /** True for a card that a person or an agent put there on purpose. */
  shown: z.optional(bool),
  text: z.optional(str),
  color: z.optional(str),
  name: z.optional(str),
  mime: z.optional(str),
  class: z.optional(MediaClass),
  size: z.optional(num),
  renderId: z.optional(strOrNull),
  note: z.optional(strOrNull),
  /** The path of the file in the project, when it is an asset of the project. */
  path: z.optional(strOrNull),
  width: z.optional(num),
  height: z.optional(num),
});
export type SpaceItemMeta = z.infer<typeof SpaceItemMeta>;

export const SpaceItem = z.object({
  id: str,
  project_id: str,
  thread_id: str,
  kind: SpaceItemKind,
  title: str,
  ref: strOrNull,
  x: num,
  y: num,
  w: num,
  meta: SpaceItemMeta,
  created_by: str,
  author_kind: AuthorKind,
  sent: bool,
  created: str,
  removed: bool,
});
export type SpaceItem = z.infer<typeof SpaceItem>;

/** A card of GET /api/threads/:t/space. A render card and a video card also carry their render. */
export const SpaceCard = z.extend(SpaceItem, { render: z.optional(z.nullable(Render)) });
export type SpaceCard = z.infer<typeof SpaceCard>;

// ------------------------------------------------------------ changes, merges, assets, artifacts

export const ChangeFile = z.object({ path: str, before: strOrNull, after: strOrNull });
export type ChangeFile = z.infer<typeof ChangeFile>;

export const AssetChange = ChangeFile;
export type AssetChange = ChangeFile;

export const Change = z.object({
  id: str,
  project_id: str,
  thread_id: strOrNull,
  kind: ChangeKind,
  author: str,
  reason: str,
  /** The IDs of the notes that the change answers, with commas between them. */
  note_id: strOrNull,
  script: strOrNull,
  files: z.array(ChangeFile),
  commit_before: strOrNull,
  commit_after: strOrNull,
  created: str,
});
export type Change = z.infer<typeof Change>;

/** GET /api/renders/:r/changes: what changed since the last approved render. */
export const RenderChanges = z.object({
  since: z.union([
    z.object({ renderId: str, version: numOrNull, commit: strOrNull }),
    z.object({ thread: strOrNull, commit: strOrNull }),
  ]),
  changes: z.array(Change),
  stat: str,
  patch: str,
  assets: z.array(AssetChange),
  approvals: z.array(Approval),
  versions: z.array(z.pick(Render, { id: true, version: true, review: true, status: true, created: true, thread_id: true })),
});
export type RenderChanges = z.infer<typeof RenderChanges>;

export const Merge = z.object({
  id: str,
  project_id: str,
  thread_id: str,
  render_id: strOrNull,
  status: MergeStatus,
  approved_by: str,
  merge_thread_id: strOrNull,
  message: strOrNull,
  commit_sha: strOrNull,
  created: str,
  updated: str,
});
export type Merge = z.infer<typeof Merge>;

/** POST /api/renders/:r/approve. */
export const RenderApproved = z.object({ render: StoredRender, merge: z.nullable(Merge) });
export type RenderApproved = z.infer<typeof RenderApproved>;

/** POST /api/projects/:p/boards/:b/approve. */
export const BoardApproved = z.object({ ok: z.literal(true), merge: z.nullable(Merge) });
export type BoardApproved = z.infer<typeof BoardApproved>;

/** POST /api/threads/:t/settle and /approve. */
export const Merging = z.object({ merge: Merge });
export type Merging = z.infer<typeof Merging>;

/** An asset of the store of a project, with the live branches that use it. */
export const StoreAsset = z.object({
  hash: str,
  size: num,
  name: str,
  mime: strOrNull,
  supplied_by: strOrNull,
  created: str,
  present: bool,
  branches: z.array(z.object({ branch: str, path: str })),
});
export type StoreAsset = z.infer<typeof StoreAsset>;

/** POST /api/threads/:t/materialize: the paths of the manifest, by what the server did with each one. */
export const Materialized = z.object({ linked: z.array(str), copied: z.array(str), missing: z.array(str) });
export type Materialized = z.infer<typeof Materialized>;

/** POST /api/projects/:p/assets. */
export const Uploaded = z.object({ hash: str, size: num, name: str });
export type Uploaded = z.infer<typeof Uploaded>;

export const Artifact = z.object({
  id: str,
  project_id: str,
  thread_id: strOrNull,
  name: str,
  hash: str,
  size: num,
  mime: strOrNull,
  /** What the artifact delivers: "render:<id>", "board:<id>", "thread:<id>" or a target. */
  of: strOrNull,
  request: strOrNull,
  note: strOrNull,
  author: str,
  author_kind: AuthorKind,
  created: str,
  removed: num,
  /** A short name for `of`. */
  ofLabel: strOrNull,
});
export type Artifact = z.infer<typeof Artifact>;

/** GET /api/fonts: the faces of a system font family. */
export const FontFace = z.object({ i: num, weight: num, italic: bool });
export type FontFace = z.infer<typeof FontFace>;

/** The answer of a POST that has nothing else to say. */
export const Ok = z.object({ ok: z.literal(true) });
export type Ok = z.infer<typeof Ok>;

/** The body of each error answer. */
export const ApiErrorBody = z.object({ error: str });
export type ApiErrorBody = z.infer<typeof ApiErrorBody>;

// ------------------------------------------------------------ events

/** The project and the thread of an event, when it has them. */
export const Scope = z.object({ projectId: z.optional(str), threadId: z.optional(strOrNull) });
export type Scope = z.infer<typeof Scope>;

const event = <K extends string, S extends z.core.$ZodLooseShape>(type: K, shape: S) => z.extend(Scope, { type: z.literal(type), ...shape });

/** An event of the hub of the server. The WebSocket sends each one to each person. */
export const HubEvent = z.discriminatedUnion("type", [
  event("clients", {}),
  event("rename", { from: str, to: str }),
  event("fleet", {}),
  event("project-chat", { projectId: str, message: ProjectMessage }),
  event("project-chat-busy", { projectId: str, busy: bool }),
  event("project", { projectId: str, deleted: z.optional(bool) }),
  event("thread", { projectId: str, threadId: str }),
  event("item", { threadId: str, item: Item }),
  event("render", { projectId: str, render: Render }),
  event("space", { projectId: str, threadId: str, itemId: z.optional(str) }),
  event("note", { projectId: str, note: z.optional(Note) }),
  event("board", { projectId: str, board: str }),
  event("change", { projectId: str }),
  event("merge", { projectId: str, merge: z.optional(Merge) }),
  event("assets", { projectId: str }),
  event("artifacts", { projectId: str }),
  /** An extension changed: its files, its scope or its people. A client loads the list of extensions again. */
  event("extensions", { name: z.optional(str) }),
  /** The items that extensions give to the @ menu changed in a project. */
  event("ext-items", { projectId: str }),
]);
export type HubEvent = z.infer<typeof HubEvent>;

/** The first message of the WebSocket: who the server sees. */
export const HelloEvent = event("hello", { actor: Actor });
export type HelloEvent = z.infer<typeof HelloEvent>;

/** Each message of the WebSocket. */
export const ServerEvent = z.discriminatedUnion("type", [...HubEvent.def.options, HelloEvent]);
export type ServerEvent = z.infer<typeof ServerEvent>;

export type HubEventType = HubEvent["type"];
/** The event of one type. */
export type HubEventOf<K extends HubEventType> = Extract<HubEvent, { type: K }>;

const skillRoute = z.enum(["file", "headless", "instance", "computer"]);
const skillRunsOn = z.enum(["server", "worker", "instance"]);
/** Where a skill is: in `skills/` of the project, in an extension, or in the library for all projects. */
const skillScope = z.enum(["project", "extension", "library"]);

/** GET /api/skills: one skill of the library catalog. */
export const CatalogSkill = z.object({
  name: str,
  description: str,
  apps: z.array(str),
  routes: z.array(skillRoute),
  runsOn: skillRunsOn,
  scope: skillScope,
});
export type CatalogSkill = z.infer<typeof CatalogSkill>;

/** The skills, the project skills first. `problems` names each folder in `skills/` of the project that is not a correct skill. */
export const SkillList = z.object({ skills: z.array(CatalogSkill), problems: z.array(str) });
export type SkillList = z.infer<typeof SkillList>;

/** GET /api/skills/:name: the instructions of one skill and its files. */
export const SkillDoc = z.object({
  name: str,
  scope: skillScope,
  /** The folder of the skill on the server machine. */
  dir: str,
  /** SKILL.md, the whole text. */
  text: str,
  /** Each file of the skill, relative to its folder. */
  files: z.array(str),
});
export type SkillDoc = z.infer<typeof SkillDoc>;

/** One skill that the finder returns for a request. */
export const FoundSkill = z.object({
  name: str,
  /** One line on why the skill fits the request. */
  why: str,
  scope: skillScope,
  routes: z.array(skillRoute),
  runsOn: skillRunsOn,
  /** Whether the apps of the fleet can run the skill now (see canRunOn in src/server/tools.ts). Null: no machine has sent an inventory yet. */
  canRun: z.nullable(bool),
});
export type FoundSkill = z.infer<typeof FoundSkill>;

/** POST /api/skills/find: at most five skills. `by` says whether the model or a word match chose them. */
export const SkillsFound = z.object({ skills: z.array(FoundSkill), by: z.enum(["model", "words"]) });
export type SkillsFound = z.infer<typeof SkillsFound>;

/**
 * A branch of the library repository that adds or changes one skill for all
 * projects. An agent writes the skill in `dir` and submits it; a person
 * approves it, and the server merges the branch.
 */
export const LibraryChange = z.object({
  id: str,
  skill: str,
  branch: str,
  /** The folder of the skill in the worktree of the branch. */
  dir: str,
  status: z.enum(["draft", "submitted", "merged", "dropped"]),
  thread_id: z.nullable(str),
  project_id: z.nullable(str),
  created_by: str,
  approved_by: z.nullable(str),
  commit_sha: z.nullable(str),
  /** Why the last merge did not happen, or null. */
  message: z.nullable(str),
  created: str,
  updated: str,
});
export type LibraryChange = z.infer<typeof LibraryChange>;

/** POST /api/skills/new: the folder of the new skill. A skill for all projects also has its library change. */
export const NewSkill = z.object({
  name: str,
  scope: skillScope,
  dir: str,
  /** True when the skill was there already, so the folder holds it and not a new skeleton. */
  existed: bool,
  change: z.nullable(LibraryChange),
});
export type NewSkill = z.infer<typeof NewSkill>;

/** One public source that the scout found. */
export const ScoutSource = z.object({
  url: str,
  /** The license as the source states it, or "unknown". */
  license: str,
  note: str,
});
export type ScoutSource = z.infer<typeof ScoutSource>;

/** POST /api/skills/scout: what the scout found, and the scratch folder that holds its notes. */
export const ScoutFound = z.object({ sources: z.array(ScoutSource), scratch: str });
export type ScoutFound = z.infer<typeof ScoutFound>;

/** GET /api/secrets: one secret that a view sees, by name. The value never leaves the server in an answer. */
export const SecretInfo = z.object({
  name: str,
  scope: z.enum(["fleet", "project", "thread"]),
  set_by: str,
  updated: str,
  /** True when a secret of a narrower scope has the same name, so this value is not the one that agents get. */
  hidden: bool,
});
export type SecretInfo = z.infer<typeof SecretInfo>;

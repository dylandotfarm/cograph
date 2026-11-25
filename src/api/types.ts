/**
 * The JSON that the HTTP API sends, and the events that the WebSocket sends.
 *
 * The server and the browser both use these types, so this module imports
 * nothing from Node. A field that the server stores as JSON text arrives
 * here as its parsed value.
 */
import type { Shape } from "../format/annotate.js";
import type { Project, Rate } from "../format/types.js";
import type { Problem } from "../format/validate.js";

// ------------------------------------------------------------ the words of the rows

export type ThreadKind = "general" | "script" | "board" | "shot" | "sequence" | "sound" | "edit" | "merge";
/** What the agent of a thread does now. */
export type ThreadStatus = "idle" | "starting" | "running" | "error";
/** Where a thread is in its life. A settled thread is "approved" until its branch merges. */
export type ThreadState = "active" | "approved" | "merged" | "archived";
export type RenderStatus = "queued" | "rendering" | "done" | "failed" | "cancelled";
export type RenderReview = "none" | "pending" | "agent-review" | "agent-changes" | "changes" | "ready" | "approved";
/** "draft" waits in the composer; "reply" is the status of each reply. */
export type NoteStatus = "open" | "sent" | "resolved" | "addressed" | "draft" | "reply";
export type MergeStatus = "queued" | "merging" | "merged" | "failed" | "conflict" | "nothing";
export type Decision = "approve" | "changes" | "unclear";
export type AuthorKind = "person" | "agent";
export type SpaceItemKind = "render" | "media" | "board" | "preview" | "text";
export type ChangeKind = "edit" | "import" | "merge";
export type ServeMode = "localhost" | "lan" | "tailscale";
export type MediaClass = "image" | "video" | "audio" | "file";

// ------------------------------------------------------------ clients and the fleet

export interface Actor {
  /** A person, or the agent of a thread. */
  kind: AuthorKind;
  name: string;
  userId?: string;
  threadId?: string;
}

/** GET /api/me: the actor of the token, and the server. */
export interface Me extends Actor {
  /** The host name that identifies this client in the fleet. */
  host: string | null;
  server: { agents: boolean; autoReview: boolean; version: string; host: string };
}

/** A machine of the fleet, as GET /api/users lists it. */
export interface Client {
  id: string;
  name: string;
  host: string | null;
  created: string;
}

/** POST /api/join. */
export interface Joined {
  id: string;
  name: string;
  token: string;
}

export interface Tailscale {
  running: boolean;
  ip: string | null;
  dnsName: string | null;
  error?: string;
}

/** GET /api/fleet: what the fleet panel shows. */
export interface FleetInfo {
  mode: ServeMode | "custom";
  url: string;
  token: string;
  listening: string[];
  lan: string | null;
  tailscale: Tailscale;
  /** The address that the QR code holds. */
  join: string;
  commands: { web: string; worker: string; terminal: string };
}

export interface FleetMessage {
  seq: number;
  kind: "user" | "assistant" | "tool" | "error";
  author: string | null;
  data: { text?: string; name?: string; summary?: string };
  created: string;
}

/** GET /api/fleet/chat. */
export interface FleetChatLog {
  messages: FleetMessage[];
  busy: boolean;
}

/** A remote render worker, from GET /api/workers. */
export interface Worker {
  id: string;
  name: string;
  info: Record<string, unknown>;
  last_seen: string;
}

// ------------------------------------------------------------ projects and threads

/** A project, as GET /api/projects lists it. */
export interface ProjectInfo {
  id: string;
  name: string;
  repo: string;
  created: string;
  created_by: string | null;
  /** 1 when a person archived the project. */
  archived: number;
}

/** GET /api/projects/:p. */
export interface ProjectDetail extends ProjectInfo {
  threads: Thread[];
}

/** GET /api/projects/:p/source. */
export interface ProjectSource {
  project: Project;
  problems: Problem[];
  sha: string | null;
}

export interface ThreadMeta {
  /** "<board>/<frame>" for a shot thread that started from a board frame. */
  boardFrame?: string;
  /** The merge that a merge thread is for. */
  mergeOf?: string;
  branch?: string;
  [key: string]: unknown;
}

/** A thread. The server never sends its token. */
export interface Thread {
  id: string;
  project_id: string;
  title: string;
  kind: ThreadKind;
  branch: string;
  worktree: string;
  base: string;
  status: ThreadStatus;
  state: ThreadState;
  session_id: string | null;
  target: string | null;
  model: string | null;
  created_by: string | null;
  created: string;
  updated: string;
  auto_rounds: number;
  meta: ThreadMeta;
}

/** GET /api/threads/:t: the thread, and the number of messages that wait for its agent. */
export interface ThreadDetail extends Thread {
  queue: number;
}

/** GET /api/threads/:t/diff. */
export interface ThreadDiff {
  stat: string;
  patch: string;
  dirty: string;
  log: string;
}

/** A chip in the chat: a drawover, a card of the space, or a file. */
export interface Chip {
  kind: "drawover" | "item" | "file";
  id: string;
  label: string;
}

// ------------------------------------------------------------ the timeline of a thread

interface ItemBase {
  id: string;
  thread_id: string;
  seq: number;
  author: string | null;
  created: string;
}

export interface UserItemData {
  text: string;
  chips: Chip[];
  authorKind: AuthorKind;
  /** True while the message waits for the turn before it. */
  queued: boolean;
  images: string[];
}

export interface ToolItemData {
  name: string;
  summary: string;
  status: "running" | "done" | "error";
  output?: string;
}

export interface ResultItemData {
  ok: boolean;
  durationMs?: number;
  costUsd?: number;
  turns?: number;
  error?: string;
}

/** Something that happened in the thread, in words. `event` says what. */
export interface EventItemData {
  text: string;
  event?: string;
  renderId?: string;
  itemId?: string;
  mergeThreadId?: string;
}

export interface RenderItemData {
  renderId: string;
  target: string;
  version: number | null;
  draft: boolean;
  status: RenderStatus;
  progress?: number;
  review?: RenderReview;
  /** The status of the checks. */
  checks?: CheckStatus | null;
  error?: string | null;
}

export interface ChangeItemData {
  changeId: string;
  reason: string;
  notes: string[];
  files: string[];
  commit: string | null;
  kind: ChangeKind;
}

export interface ReviewItemData {
  renderId: string;
  decision: Decision;
  summary: string;
  /** The number of notes of the reviewer. */
  notes: number;
}

/** An item of the timeline of a thread. The kind tells the shape of its data. */
export type Item =
  | (ItemBase & { kind: "user"; data: UserItemData })
  | (ItemBase & { kind: "assistant"; data: { text: string } })
  | (ItemBase & { kind: "tool"; data: ToolItemData })
  | (ItemBase & { kind: "result"; data: ResultItemData })
  | (ItemBase & { kind: "event"; data: EventItemData })
  | (ItemBase & { kind: "error"; data: { text: string } })
  | (ItemBase & { kind: "render"; data: RenderItemData })
  | (ItemBase & { kind: "change"; data: ChangeItemData })
  | (ItemBase & { kind: "review"; data: ReviewItemData });

export type ItemKind = Item["kind"];
/** The data of an item of one kind. */
export type ItemData<K extends ItemKind = ItemKind> = Extract<Item, { kind: K }>["data"];

// ------------------------------------------------------------ renders

export type CheckStatus = "pass" | "warn" | "fail" | "info";

export interface Check {
  id: string;
  title: string;
  status: CheckStatus;
  detail: string;
  /** Frame ranges [first, last] that the check found, for markers on the timeline. */
  ranges?: [number, number][];
}

/** The result of the automated checks of a render: checks.json. */
export interface Checks {
  status: CheckStatus;
  checks: Check[];
}

/** The size and the length of a review package. */
export interface RenderInfo {
  frames: number;
  width: number;
  height: number;
  proxyWidth: number;
  proxyHeight: number;
  rate: Rate;
  hasAudio: boolean;
  seconds: number;
}

export interface Render {
  id: string;
  project_id: string;
  thread_id: string | null;
  /** A render target, or "file:<name>" for a video or a sound file in a space. */
  target: string;
  commit_sha: string | null;
  /** Null for a draft. */
  version: number | null;
  draft: boolean;
  status: RenderStatus;
  progress: number;
  review: RenderReview;
  checks: Checks | null;
  info: RenderInfo | null;
  error: string | null;
  worker: string | null;
  requested_by: string | null;
  created: string;
  finished: string | null;
  /** The hash of the file of a "file:" render. */
  source: string | null;
}

/** A render as the database holds it: checks and info are JSON text, and draft is 0 or 1. POST /api/renders/:r/approve sends this form. */
export interface StoredRender extends Omit<Render, "checks" | "info" | "draft"> {
  checks: string | null;
  info: string | null;
  draft: number;
}

/** POST /api/renders/:r/approve. */
export interface RenderApproved {
  render: StoredRender;
  merge: Merge | null;
}

/** GET /api/renders/:r/wait. `key` changes when the render changes. */
export interface RenderWait {
  render: Render;
  key: string;
}

/** GET /api/projects/:p/main: for each target, the render of the commit of main and the last approved render. */
export interface MainView {
  head: string;
  targets: { target: string; current: Render | null; approved: Render | null }[];
}

export interface AssetChange {
  path: string;
  before: string | null;
  after: string | null;
}

/** GET /api/renders/:r/changes: what changed since the last approved render. */
export interface RenderChanges {
  since: { renderId: string; version: number | null; commit: string | null } | { thread: string | null; commit: string | null };
  changes: Change[];
  stat: string;
  patch: string;
  assets: AssetChange[];
  approvals: Approval[];
  versions: Pick<Render, "id" | "version" | "review" | "status" | "created" | "thread_id">[];
}

/** A job that POST /api/worker/claim gives to a remote worker. */
export interface WorkerJob extends Render {
  compareTo: { renderId: string; stats: { grid: [number, number]; frames: number[][] } } | null;
  sourceUrl: string;
  repoHasWorktree: boolean;
  project: string;
}

// ------------------------------------------------------------ review

export interface Note {
  id: string;
  project_id: string;
  thread_id: string | null;
  render_id: string | null;
  item_id: string | null;
  /** "contact": the drawing is on the contact sheet of the render. */
  surface: string | null;
  board: string | null;
  board_frame: string | null;
  frame_in: number | null;
  frame_out: number | null;
  text: string;
  shapes: Shape[];
  author: string;
  author_kind: AuthorKind;
  parent_id: string | null;
  status: NoteStatus;
  created: string;
}

export interface Approval {
  id: string;
  project_id: string;
  render_id: string | null;
  thread_id: string | null;
  board: string | null;
  decision: Decision;
  author: string;
  author_kind: AuthorKind;
  body: string | null;
  created: string;
}

/** An approval by a person, as GET /api/projects/:p/approved lists it. */
export interface Approved {
  id: string;
  /** "render:<id>", "board:<id>" or "thread:<id>". */
  of: string | null;
  label: string | null;
  thread_id: string | null;
  author: string;
  body: string | null;
  created: string;
}

/** POST /api/projects/:p/boards/:b/approve. */
export interface BoardApproved {
  ok: true;
  merge: Merge | null;
}

/** POST /api/threads/:t/feedback. */
export interface FeedbackSent {
  notes: number;
  files: number;
}

/** A shape of a drawover, as the agent reads it. */
export interface DrawoverShape {
  index: number;
  type: Shape["type"];
  color: string;
  bbox: {
    norm: { x: number; y: number; w: number; h: number };
    px: { x: number; y: number; w: number; h: number } | null;
  };
  text?: string;
  from?: [number, number];
  to?: [number, number];
  points_to?: string;
  /** The number of points of a pen or a highlight. */
  points?: number;
  /** The frames of the contact sheet that the shape covers. */
  frames?: number[];
}

/** What a drawing is on. */
export interface DrawoverSource {
  kind: "render" | "video" | "image" | "board-frame" | "contact-sheet";
  renderId?: string;
  target?: string;
  version?: number | null;
  frameIn?: number | null;
  frameOut?: number | null;
  itemId?: string | null;
  itemTitle?: string | null;
  board?: string | null;
  boardFrame?: string | null;
  /** The full size of the source, in pixels. */
  width: number;
  height: number;
}

/** GET /api/drawovers/:n: the JSON that describes a drawover to an agent. */
export interface Drawover {
  id: string;
  author: string;
  text: string | null;
  on: DrawoverSource;
  coordinates: string;
  shapes: DrawoverShape[];
}

// ------------------------------------------------------------ the space of a thread

export interface SpaceItemMeta {
  /** True for a card that a person or an agent put there on purpose. */
  shown?: boolean;
  text?: string;
  color?: string;
  name?: string;
  mime?: string;
  class?: MediaClass;
  size?: number;
  renderId?: string | null;
  note?: string | null;
  /** The path of the file in the project, when it is an asset of the project. */
  path?: string | null;
  width?: number;
  height?: number;
  [key: string]: unknown;
}

export interface SpaceItem {
  id: string;
  project_id: string;
  thread_id: string;
  kind: SpaceItemKind;
  title: string;
  ref: string | null;
  x: number;
  y: number;
  w: number;
  meta: SpaceItemMeta;
  created_by: string;
  author_kind: AuthorKind;
  sent: boolean;
  created: string;
  removed: boolean;
}

/** A card of GET /api/threads/:t/space. A render card and a video card also carry their render. */
export interface SpaceCard extends SpaceItem {
  render?: Render | null;
}

// ------------------------------------------------------------ changes, merges, assets, artifacts

export interface ChangeFile {
  path: string;
  before: string | null;
  after: string | null;
}

export interface Change {
  id: string;
  project_id: string;
  thread_id: string | null;
  kind: ChangeKind;
  author: string;
  reason: string;
  /** The IDs of the notes that the change answers, with commas between them. */
  note_id: string | null;
  script: string | null;
  files: ChangeFile[];
  commit_before: string | null;
  commit_after: string | null;
  created: string;
}

export interface Merge {
  id: string;
  project_id: string;
  thread_id: string;
  render_id: string | null;
  status: MergeStatus;
  approved_by: string;
  merge_thread_id: string | null;
  message: string | null;
  commit_sha: string | null;
  created: string;
  updated: string;
}

/** POST /api/threads/:t/settle and /approve. */
export interface Merging {
  merge: Merge;
}

/** An asset of the store of a project, with the live branches that use it. */
export interface StoreAsset {
  hash: string;
  size: number;
  name: string;
  mime: string | null;
  supplied_by: string | null;
  created: string;
  present: boolean;
  branches: { branch: string; path: string }[];
}

/** POST /api/projects/:p/assets. */
export interface Uploaded {
  hash: string;
  size: number;
  name: string;
}

export interface Artifact {
  id: string;
  project_id: string;
  thread_id: string | null;
  name: string;
  hash: string;
  size: number;
  mime: string | null;
  /** What the artifact delivers: "render:<id>", "board:<id>", "thread:<id>" or a target. */
  of: string | null;
  request: string | null;
  note: string | null;
  author: string;
  author_kind: AuthorKind;
  created: string;
  removed: number;
  /** A short name for `of`. */
  ofLabel: string | null;
}

/** GET /api/fonts: the faces of a system font family. */
export interface FontFace {
  i: number;
  weight: number;
  italic: boolean;
}

/** The answer of a POST that has nothing else to say. */
export interface Ok {
  ok: true;
}

/** The body of each error answer. */
export interface ApiErrorBody {
  error: string;
}

// ------------------------------------------------------------ events

/** The project and the thread of an event, when it has them. */
export interface Scope {
  projectId?: string;
  threadId?: string | null;
}

/** An event of the hub of the server. The WebSocket sends each one to each person. */
export type HubEvent =
  | (Scope & { type: "clients" })
  | (Scope & { type: "rename"; from: string; to: string })
  | (Scope & { type: "fleet" })
  | (Scope & { type: "fleet-chat"; message: FleetMessage })
  | (Scope & { type: "fleet-chat-busy"; busy: boolean })
  | (Scope & { type: "project"; projectId: string; deleted?: boolean })
  | (Scope & { type: "thread"; projectId: string; threadId: string })
  | (Scope & { type: "item"; threadId: string; item: Item })
  | (Scope & { type: "render"; projectId: string; render: Render })
  | (Scope & { type: "space"; projectId: string; threadId: string; itemId?: string })
  | (Scope & { type: "note"; projectId: string; note?: Note })
  | (Scope & { type: "board"; projectId: string; board: string })
  | (Scope & { type: "change"; projectId: string })
  | (Scope & { type: "merge"; projectId: string; merge: Merge | undefined })
  | (Scope & { type: "assets"; projectId: string })
  | (Scope & { type: "artifacts"; projectId: string });

/** The first message of the WebSocket: who the server sees. */
export interface HelloEvent extends Scope {
  type: "hello";
  actor: Actor;
}

/** Each message of the WebSocket. */
export type ServerEvent = HubEvent | HelloEvent;

export type HubEventType = HubEvent["type"];
/** The event of one type. */
export type HubEventOf<K extends HubEventType> = Extract<HubEvent, { type: K }>;

/**
 * The SDK of cograph extension panels, API version 1. A panel page loads it
 * with <script src="/ext-sdk/cograph.js"></script>, and gets `cograph`.
 *
 * Put `// @ts-check` and `/// <reference path="<this file>" />` at the top
 * of the script of a panel to check it against these types.
 * src/extsdk/cograph.ts is the code: keep the two the same.
 */

declare namespace cograph {
  interface Context {
    apiVersion: number;
    /** The person who uses the panel. */
    me: { name: string; kind: string };
    /** The open project, or null. */
    project: { id: string; name: string } | null;
    /** The open thread, or null in the project view. */
    thread: { id: string; title: string; branch: string; kind: string } | null;
    extension: { key: string; name: string; title: string; scope: "user" | "fleet" | "project"; base: string };
    panel: { id: string; title: string };
    view: "project" | "thread";
    /** The address of the server, for example http://127.0.0.1:4170. */
    origin: string;
    /** The color tokens of the theme of the person, for example tokens["--accent"]. The SDK sets them on the page. */
    tokens: Record<string, string>;
  }

  /** What an action did. */
  interface Run {
    id: string;
    action: string;
    ok: boolean;
    /** The JSON on the last line of the output of the action, or { text } with the output. */
    result: unknown;
    log: string;
    /** The files that the action wrote in COGRAPH_OUT. */
    files: string[];
    dir: string;
    base: string;
    ms: number;
    /** The address of one of the files, for an <img>, a <video> or a link. */
    url(file: string): string;
  }

  /** An event of the server: a render, a thread, a note, a change of the space and others. `type` names it. */
  interface ServerEvent {
    type: string;
    projectId?: string;
    threadId?: string | null;
    [key: string]: unknown;
  }

  type From = { from?: "main" | "thread" };

  /** The SDK version: the API version of the cograph that serves it. */
  const version: number;
  /** The context. Wait for it before anything else. */
  const ready: Promise<Context>;
  /** The context after `ready`, else null. */
  const context: Context | null;

  /** The HTTP API of cograph, as the person. A path starts with /api/. The answer is the JSON of the server. */
  const api: {
    request(method: string, path: string, body?: unknown): Promise<unknown>;
    get(path: string): Promise<unknown>;
    post(path: string, body?: unknown): Promise<unknown>;
    delete(path: string): Promise<unknown>;
  };
  /** An absolute address of a path of the API, with the login, for the src of an <img> or a <video>. */
  function url(path: string): string;
  /** The bytes of a file of the API. */
  function bytes(path: string): Promise<ArrayBuffer>;
  /** POST a file to a path of the API. */
  function upload(path: string, file: Blob): Promise<unknown>;

  /** Listen to the events of the server for this project ("render", "thread", "space", "note", …), "theme", or "*" for each one. Returns a function that stops it. */
  function on(type: string, f: (e: ServerEvent) => void): () => void;

  function toast(message: string, kind?: "info" | "error"): Promise<unknown>;
  const open: {
    render(id: string): Promise<unknown>;
    thread(id: string): Promise<unknown>;
    /** A tab of the client: "space", "overview", "main", "assets", "artifacts", "extensions", or ext:<h|p>.<extension>.<panel>. "fleet" opens the fleet page, which has no tab. */
    tab(id: string): Promise<unknown>;
  };

  /** Lines for the log of the extension. The agent reads it with `cograph ext logs`. An error of the page goes there by itself. */
  function log(...args: unknown[]): void;
  function warn(...args: unknown[]): void;
  function error(...args: unknown[]): void;

  const agent: {
    /** Write to the agent of the open thread, or to the project agent in the project view (or with to). */
    send(message: string, opts?: { to?: "thread" | "project" }): Promise<unknown>;
  };

  /** Run an action of this extension on the server, and wait for it. */
  function action(id: string, input?: unknown): Promise<Run>;

  /** One JSON value for each person and each extension: settings, presets. 1 MB at most. */
  const data: {
    get(): Promise<unknown>;
    set(value: unknown): Promise<unknown>;
  };

  /** The files of the project: the worktree of the open thread, or main. */
  const files: {
    list(opts?: From): Promise<string[]>;
    read(path: string, opts?: From): Promise<string>;
    readJson(path: string, opts?: From): Promise<unknown>;
    /** Write a text file in the worktree of the open thread. With a message, commit it as a change of the person. */
    write(path: string, content: string, opts?: { message?: string }): Promise<unknown>;
  };

  const project: {
    /** The project, parsed: shots, sequences, boards, the edit. */
    source(opts?: From): Promise<unknown>;
  };

  const renders: {
    /** The renders of the project, the newest first; of the open thread unless thread is null. */
    list(opts?: { thread?: string | null; target?: string; drafts?: boolean }): Promise<unknown>;
    videoUrl(renderId: string): string;
    frameUrl(renderId: string, frame: number): string;
    contactUrl(renderId: string): string;
  };

  /** The space of the open thread. */
  const space: {
    add(file: Blob, name: string, opts?: { title?: string; note?: string }): Promise<unknown>;
    list(): Promise<unknown>;
  };

  /** One person in a room. `presence` is what their panel set with room.presence(). */
  interface RoomPeer { id: string; name: string; color: string; presence: unknown }
  interface RoomEntry { seq: number; at: string; by: string; data: unknown }

  /** A room of this extension in the project: a document, a board. The people in it see each other at once. */
  interface Room {
    readonly name: string;
    /** You: your id, your name and your color. */
    self: RoomPeer;
    /** The others in the room now, by id. */
    readonly peers: Map<string, RoomPeer>;
    /** The log of the room: the entries that were appended (or one compacted entry, then the later ones). */
    log: RoomEntry[];
    /** A message for the others now. It is not kept: a cursor that moves, a ping. */
    send(data: unknown): void;
    /** An entry of the log. The others get it now; a person who comes later reads it. */
    append(data: unknown): void;
    /** What the others see of you: a cursor, a selection. They get it with the "presence" event. */
    presence(data: unknown): void;
    /** One entry in place of the log up to now: the state that the log makes. */
    compact(data: unknown): void;
    /**
     * Events: "join" (peer), "leave" (peer), "presence" (peer), "message" (data, peer),
     * "append" (entry, peer), "compact" (entry), "removed", "closed", "error" (text).
     */
    on(type: string, f: (a: any, b?: any) => void): () => void;
    leave(): void;
  }

  /** Join a room, with its log and the people in it. */
  function room(name: string): Promise<Room>;
  /**
   * A Yjs document that each person in the room edits at the same time, kept in the log of the room.
   * Load /ext-sdk/yjs.js before /ext-sdk/cograph.js: it sets the global `Y`.
   */
  function sharedDoc(name: string): Promise<{ doc: any; room: Room; Y: any }>;
  const rooms: {
    /** The rooms of this extension in the project, the newest first: { name, entries, bytes, updated, people }. */
    list(): Promise<unknown>;
    remove(name: string): Promise<unknown>;
  };

  /** The composer of the chat of the view. */
  const chat: {
    /** Put a file into the composer of the open thread: a region of a board as a PNG, a document. */
    attach(file: Blob, name: string): Promise<unknown>;
    /** Put words into the composer: a reference such as @[frame 2], a quote. */
    insert(text: string): Promise<unknown>;
  };

  /** An item for the @ menu of the chat. */
  interface MentionItem {
    /** Letters, digits and . _ : - (96 at most). */
    id: string;
    /** The name in the menu, 80 characters at most. */
    label: string;
    detail?: string;
    /** What the agent reads when a person names the item: what it is, where its data is, and how to change it. */
    text: string;
    /** The hash of an image in the asset store (cograph.assets.upload gives it). The agent sees the image. */
    image?: string;
  }
  const mentions: {
    /** Give items to the @ menu. An item with the id of an item that is there takes its place; with replace, the list is only these. */
    set(items: MentionItem[], opts?: { replace?: boolean }): Promise<unknown>;
    remove(id: string): Promise<unknown>;
  };

  const assets: {
    /** Put a file into the asset store of the project. The answer is { hash, size }. */
    upload(file: Blob, name: string): Promise<unknown>;
  };

  const artifacts: {
    /** The artifacts of the project, the newest first: { id, name, size, created, author, request, ... }. */
    list(): Promise<unknown>;
    /** The address of the file of an artifact, for a download link. */
    fileUrl(id: string): string;
    /** A zip artifact as a website: `url` is its index.html, for the src of an <iframe>. */
    site(id: string): Promise<{ url: string; base: string; entry: string | null }>;
  };
}

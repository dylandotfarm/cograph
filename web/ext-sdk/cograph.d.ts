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
    /** The login of the person. url() puts it in an address; you rarely need it. */
    token: string;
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
    /** A tab of the client: "space", "overview", "main", "assets", "artifacts", "fleet", "extensions", or ext:<h|p>.<extension>.<panel>. */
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
}

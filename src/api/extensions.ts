/**
 * Extensions: the contract between cograph and the code that people (and
 * their agents) add to it. An extension is a folder with `extension.json`.
 * It can add panels (tabs of the right column), actions (scripts that the
 * server runs), skills (for the agents) and a theme (the colors of the
 * client).
 *
 * This contract has a version, API_VERSION. cograph can change all its code
 * behind it; an extension that uses only this contract keeps working after
 * an update. The browser, the server and the command line share this module,
 * so it imports nothing from Node.
 */
import * as z from "zod/mini";

/** The version of the extension API that this cograph gives. */
export const API_VERSION = 1;

/** The name of an extension, a panel or an action: lower-case letters, digits and "-". */
export const EXT_NAME_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;

/**
 * Where an extension is, and who sees it:
 * - user: in the folder of the server; only its owner and the people it is shared with see it.
 * - fleet: in the folder of the server; each person of the fleet sees it.
 * - project: in `extensions/` of a project; it lands through a thread and the merge queue, like other work.
 */
export const ExtScope = z.enum(["user", "fleet", "project"]);
export type ExtScope = z.infer<typeof ExtScope>;

/** The views where a panel can be a tab. */
export const PanelView = z.enum(["project", "thread"]);
export type PanelView = z.infer<typeof PanelView>;

const name = z.string().check(z.regex(EXT_NAME_RE, "use lower-case letters, digits and \"-\" (48 at most)"));

export const PanelSpec = z.object({
  id: name,
  title: z.string().check(z.minLength(1), z.maxLength(24)),
  /** The HTML file of the panel, relative to the folder of the extension. */
  entry: z.string(),
  /** The views that show the panel as a tab. */
  where: z.optional(z.array(PanelView)),
});
export type PanelSpec = z.infer<typeof PanelSpec>;

export const ActionSpec = z.object({
  /** The command and its arguments. The working directory is the folder of the extension. */
  run: z.array(z.string()).check(z.minLength(1)),
  description: z.optional(z.string()),
  /** Seconds before the server stops the action. 300 when not given. */
  timeout: z.optional(z.number().check(z.positive(), z.lte(3600))),
});
export type ActionSpec = z.infer<typeof ActionSpec>;

export const ThemeSpec = z.object({
  title: z.optional(z.string()),
  /** CSS custom properties of the client, for example "--accent": "#ff48b0". THEME_TOKENS names each one. */
  tokens: z.record(z.string(), z.string()),
});
export type ThemeSpec = z.infer<typeof ThemeSpec>;

/** extension.json. */
export const ExtManifest = z.object({
  name,
  title: z.optional(z.string()),
  description: z.string().check(z.minLength(1)),
  apiVersion: z.number(),
  panels: z.optional(z.array(PanelSpec)),
  actions: z.optional(z.record(z.string(), ActionSpec)),
  /** A folder of skills for the agents, relative to the folder of the extension. */
  skills: z.optional(z.string()),
  theme: z.optional(ThemeSpec),
});
export type ExtManifest = z.infer<typeof ExtManifest>;

/**
 * The color tokens of the client. A theme sets some or all of them. The
 * panels of extensions get the same values, so they look like cograph.
 */
export const THEME_TOKENS = [
  "--bg", "--surface", "--surface-alt", "--sunken", "--canvas", "--stage", "--border", "--line", "--grid",
  "--text", "--muted", "--subtle", "--faint",
  "--accent", "--accent-dim",
  "--success", "--success-dim", "--info", "--warning", "--warning-dim", "--danger", "--danger-text",
  "--working", "--code", "--user-bg",
] as const;

/** One problem that `cograph ext check` finds. An error stops the extension from loading. */
export const ExtProblem = z.object({ level: z.enum(["error", "warning"]), file: z.string(), message: z.string() });
export type ExtProblem = z.infer<typeof ExtProblem>;

/** One extension, as the API sends it. */
export const ExtInfo = z.object({
  /** The address of the extension in the API: h.<name> (user or fleet), p.<project>.<name> (main), t.<thread>.<name> (a thread). */
  key: z.string(),
  name: z.string(),
  title: z.string(),
  description: z.string(),
  scope: ExtScope,
  /** The name of the owner of a user or fleet extension, or null for a project extension. */
  owner: z.nullable(z.string()),
  /** The names of the people who see a user extension. */
  users: z.array(z.string()),
  /** The folder of the extension on the server machine. */
  dir: z.string(),
  /** It changes when a file of the extension changes. The client loads a panel again when it changes. */
  version: z.string(),
  /** True when the extension loads: its manifest is correct and its API version is one that this cograph gives. */
  ok: z.boolean(),
  problems: z.array(ExtProblem),
  /** The manifest, or null when it cannot be read. */
  manifest: z.nullable(ExtManifest),
  /** The address of the files of the panels: /ext/<capability>/ */
  base: z.string(),
});
export type ExtInfo = z.infer<typeof ExtInfo>;

/** GET /api/extensions: the extensions that a person sees in a view, and the theme of that person. */
export const ExtList = z.object({
  extensions: z.array(ExtInfo),
  /** The key of the theme that the person uses, or null for the colors of cograph. */
  theme: z.nullable(z.string()),
  apiVersion: z.number(),
});
export type ExtList = z.infer<typeof ExtList>;

/** GET /api/extensions/all: each extension of the server, also those that the person does not see. */
export const ExtCatalog = z.object({ extensions: z.array(ExtInfo) });
export type ExtCatalog = z.infer<typeof ExtCatalog>;

/** POST /api/extensions/new: the folder to write the extension in. */
export const NewExt = z.object({ ext: ExtInfo, existed: z.boolean() });
export type NewExt = z.infer<typeof NewExt>;

/** POST /api/extensions/:key/check */
export const ExtChecked = z.object({ ok: z.boolean(), problems: z.array(ExtProblem), ext: ExtInfo });
export type ExtChecked = z.infer<typeof ExtChecked>;

/** One line of the log of an extension: an error of a panel, a line that a panel logs, or the output of an action. */
export const ExtLogLine = z.object({
  at: z.string(),
  level: z.enum(["error", "warn", "info"]),
  /** Where the line comes from: panel:<id>, action:<id> or check. */
  from: z.string(),
  /** The person who used the panel or ran the action. */
  by: z.string(),
  text: z.string(),
});
export type ExtLogLine = z.infer<typeof ExtLogLine>;

/** POST /api/extensions/:key/actions/:id: what an action did. */
export const ExtRun = z.object({
  id: z.string(),
  action: z.string(),
  ok: z.boolean(),
  /** The JSON on the last line of the output, or { text } when the output is not JSON. */
  result: z.unknown(),
  /** The end of the output and the error output. */
  log: z.string(),
  /** The files that the action wrote in COGRAPH_OUT. */
  files: z.array(z.string()),
  /** The folder of those files on the server machine. */
  dir: z.string(),
  /** The address of those files: <base>/<file>. */
  base: z.string(),
  ms: z.number(),
});
export type ExtRun = z.infer<typeof ExtRun>;

/**
 * The host page of one extension panel, with no other part of the client:
 * /ext-host.html?ext=<key>&panel=<id>&project=<id>&thread=<id>&token=<login>.
 *
 * `cograph ext shot` opens it in a headless browser and takes a picture, so
 * the agent that builds a panel can look at it. The panel gets the same
 * bridge and the same theme as in the client.
 */
import { connectPanel, roomUrl } from "./extbridge.js";
import { ExtList, THEME_TOKENS, API_VERSION } from "../api/extensions.js";

const q = new URLSearchParams(location.search);
const token = q.get("token") ?? "";

async function getJson(path: string): Promise<unknown> {
  const r = await fetch(path, { headers: { authorization: `Bearer ${token}` } });
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  return r.json();
}

function field(v: unknown, k: string): string {
  return typeof v === "object" && v !== null && k in v ? String((v as Record<string, unknown>)[k]) : "";
}

function fail(text: string) {
  document.body.textContent = text;
  document.body.className = "err";
}

async function start() {
  const project = q.get("project"), thread = q.get("thread");
  const sp = new URLSearchParams();
  if (project) sp.set("project", project);
  if (thread) sp.set("thread", thread);
  const list = ExtList.parse(await getJson(`/api/extensions?${sp}`));
  const ext = list.extensions.find((e) => e.key === q.get("ext") || e.name === q.get("ext"));
  if (!ext) return fail(`no extension "${q.get("ext")}" in this view`);
  if (!ext.ok) return fail(ext.problems.map((p) => `${p.file}: ${p.message}`).join("\n"));
  const panel = ext.manifest?.panels?.find((p) => p.id === q.get("panel")) ?? ext.manifest?.panels?.[0];
  if (!panel) return fail(`the extension "${ext.name}" has no panel`);
  const theme = list.extensions.find((e) => e.key === list.theme)?.manifest?.theme?.tokens ?? {};
  for (const [k, v] of Object.entries(theme)) document.documentElement.style.setProperty(k, v);
  const me = await getJson("/api/me");
  const p = project ? await getJson(`/api/projects/${project}`) : null;
  const t = thread ? await getJson(`/api/threads/${thread}`) : null;
  const cs = getComputedStyle(document.documentElement);
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts allow-forms allow-modals allow-popups allow-downloads");
  frame.className = "ext-frame";
  connectPanel(frame, {
    token,
    context: () => ({
      apiVersion: API_VERSION, me: { name: field(me, "name"), kind: field(me, "kind") },
      project: p ? { id: field(p, "id"), name: field(p, "name") } : null,
      thread: t ? { id: field(t, "id"), title: field(t, "title"), branch: field(t, "branch"), kind: field(t, "kind") } : null,
      extension: { key: ext.key, name: ext.name, title: ext.title, scope: ext.scope, base: ext.base },
      panel: { id: panel.id, title: panel.title }, view: t ? "thread" : "project", origin: location.origin, token,
      tokens: Object.fromEntries(THEME_TOKENS.map((k) => [k, cs.getPropertyValue(k).trim()])),
    }),
    toast: (text) => console.log(`toast: ${text}`),
    roomUrl: (name) => roomUrl(ext.key, project, name, token),
    chat: () => {},
    open: () => {},
    // The log goes to the server, so the agent reads the errors of the picture with `cograph ext logs`.
    log: (level, text) => {
      void fetch(`/api/extensions/${ext.key}/log`, {
        method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ level, from: `shot:${panel.id}`, text }),
      });
    },
  });
  frame.src = `${ext.base}${panel.entry}?v=${ext.version}`;
  document.body.append(frame);
}

start().catch((e: unknown) => fail(e instanceof Error ? e.message : String(e)));

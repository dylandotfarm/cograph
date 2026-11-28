/**
 * The waits of an agent: `cograph wait`, and the wait of `cograph render`
 * for its render.
 *
 * The agent gets a message of a person only when its tool call ends. So each
 * wait also ends when a message to the thread waits. The agent reads the
 * message, and starts the wait again when it still must wait.
 */
import { join } from "node:path";
import { api, clientConfig, die, download } from "./api.js";
import { RenderWait, ThreadWait, type Render } from "../api/types.js";

/** Milliseconds from "90", "90s", "5m", "1h" or "1h30m". A bare number is seconds. Null when the text is not a time. */
export function parseDuration(s: string): number | null {
  const t = s.trim().toLowerCase();
  if (/^\d+(\.\d+)?$/.test(t)) return Number(t) * 1000;
  const parts = [...t.matchAll(/(\d+(?:\.\d+)?)(h|m|s)/g)];
  if (!parts.length || parts.map((p) => p[0]).join("") !== t) return null;
  const unit = { h: 3_600_000, m: 60_000, s: 1000 } as const;
  return parts.reduce((n, p) => n + Number(p[1]) * unit[p[2] as keyof typeof unit], 0);
}

/** A time in words: "45 s", "3 min 20 s". */
export function spoken(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  return s % 60 ? `${m} min ${s % 60} s` : `${m} min`;
}

/** What the agent reads when a message ends a wait. */
export function messageLine(waited: string): string {
  return `A message came in, so the wait stopped after ${waited}. Read the message now: it comes after this result. Then answer it, or wait again if you still must.`;
}

/** The longest wait of one command. The session lets a Bash call run this long and no longer. */
export const WAIT_LONGEST_MS = 3_600_000;

/** The thread of the agent, when the command runs in one. */
function thread(): string | undefined {
  return process.env.COGRAPH_THREAD_ID || undefined;
}

/**
 * `cograph wait <time> [--render <id>]`: wait for a time, or until the render
 * ends. A message to the thread ends the wait early.
 */
export async function cmdWait(o: { time?: string; render?: string; root: () => string }): Promise<number> {
  const threadId = thread();
  if (!threadId) die("this command works inside a cograph thread (COGRAPH_THREAD_ID is not set)");
  if (!o.time && !o.render) die("usage: cograph wait <time> [--render <id>], for example `cograph wait 10m` or `cograph wait 2h --render <id>`");
  const asked = o.time ? parseDuration(o.time) : WAIT_LONGEST_MS;
  if (asked === null || asked <= 0) die(`"${o.time}" is not a time: write 90s, 5m, 1h or 1h30m`);
  if (asked > WAIT_LONGEST_MS) console.log(`A wait is 1 h at the longest. This one is 1 h; run the command again to wait more.`);
  const total = Math.min(asked, WAIT_LONGEST_MS);
  const start = Date.now();
  for (;;) {
    const left = total - (Date.now() - start);
    if (left <= 0) { console.log(`waited ${spoken(total)}.${o.render ? " The render did not end in that time; it goes on." : ""}`); return 0; }
    const q = new URLSearchParams({ ms: String(Math.min(left, 25_000)) });
    if (o.render) q.set("render", o.render);
    const w = await api("GET", `/api/threads/${threadId}/wait?${q}`, ThreadWait);
    if (w.reason === "message") {
      console.log(messageLine(spoken(Date.now() - start)));
      if (w.render) console.log(renderLine(w.render));
      return 0;
    }
    if (w.reason === "done" && w.render) return reportRender(w.render, o.root());
  }
}

/** One line on a render that runs. */
function renderLine(r: Render): string {
  return `The render ${r.id} of ${r.target} is ${r.status}${r.status === "rendering" ? ` at ${Math.round(r.progress * 100)}%` : ""}; it goes on. To wait for it again, run \`cograph wait --render ${r.id}\`.`;
}

/**
 * Follow a render until it ends. A message to the thread of the agent ends
 * the wait early: then the render is returned as it is, with `message` true.
 */
export async function followRender(r0: Render): Promise<{ render: Render; message: boolean }> {
  const threadId = thread();
  let r = r0;
  let key: string | null = null;
  let lastPct = -1;
  const start = Date.now();
  for (;;) {
    const q = new URLSearchParams();
    if (key) q.set("since", key);
    if (threadId) q.set("thread", threadId);
    const w = await api("GET", `/api/renders/${r.id}/wait?${q}`, RenderWait);
    r = w.render;
    key = w.key;
    if (["done", "failed", "cancelled"].includes(r.status)) return { render: r, message: false };
    if (w.message) {
      console.log(messageLine(spoken(Date.now() - start)));
      console.log(renderLine(r));
      return { render: r, message: true };
    }
    const pct = Math.round(r.progress * 100);
    if (r.status === "rendering" && pct !== lastPct && pct % 20 === 0) { console.log(`rendering: ${pct}%`); lastPct = pct; }
  }
}

/** What the agent reads when a render ends: the time, the checks, and where its contact sheet is. */
export async function reportRender(r: Render, root: string): Promise<number> {
  if (r.status !== "done") die(`the render ${r.status}: ${r.error ?? ""}`);
  const dir = join(root, ".cograph", "renders", r.id.slice(0, 8));
  await download(`/api/renders/${r.id}/file/contact.png`, join(dir, "contact.png"));
  console.log(`done in ${r.info?.seconds?.toFixed(1) ?? "?"} s: ${r.info?.frames} frames at ${r.info?.width}x${r.info?.height}${r.info?.hasAudio ? ", with sound" : ""}`);
  console.log(`checks: ${r.checks?.status}`);
  for (const c of r.checks?.checks ?? []) console.log(`  ${c.status.padEnd(4)} ${c.title}: ${c.detail}`);
  console.log(`contact sheet: ${join(dir, "contact.png")}`);
  console.log(`frames: GET ${clientConfig().url}/api/renders/${r.id}/file/frames/NNNNN.jpg, or \`cograph frame ${r.id.slice(0, 8)} <N>\``);
  if (!r.draft) console.log("The automated reviewer and then a person review this render. Stop your turn now; the notes come back to you as a message.");
  return 0;
}

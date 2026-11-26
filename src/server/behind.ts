/**
 * The count of the settled changes on main that the branch of a thread does
 * not have. The thread view shows "sync main" only when the count is more
 * than 0.
 */
import type { App } from "./app.js";
import { git } from "./git.js";

/** A count that runs for each project, and a request that came while it ran. */
const counts = new Map<string, { run: Promise<void>; again: boolean }>();

/**
 * Count again for each open thread of a project. Call it when main or a branch
 * moves. One count runs at a time for each project, so an old count cannot
 * write after a new one. A request that comes while a count runs starts one
 * more count when it ends.
 */
export function countBehind(app: App, projectId: string): Promise<void> {
  const running = counts.get(projectId);
  if (running) {
    running.again = true;
    return running.run;
  }
  const entry = { run: Promise.resolve(), again: false };
  entry.run = (async () => {
    try {
      do {
        entry.again = false;
        await countOnce(app, projectId);
      } while (entry.again);
    } finally {
      counts.delete(projectId);
    }
  })();
  counts.set(projectId, entry);
  return entry.run;
}

/** Count without a wait; an error goes to the log. */
export function recountBehind(app: App, projectId: string): void {
  countBehind(app, projectId).catch((e) => console.error("count behind main:", e));
}

async function countOnce(app: App, projectId: string): Promise<void> {
  if (!app.db.raw.isOpen) return;
  const p = app.project(projectId);
  for (const t of app.threads(projectId)) {
    if (t.state === "merged" || t.state === "archived") continue;
    // With --first-parent, each merge from the queue is one change, however many commits it brought.
    const r = await git(p.repo, ["rev-list", "--count", "--first-parent", `${t.branch}..main`]);
    // The server can stop while git runs.
    if (!app.db.raw.isOpen) return;
    const behind = r.code === 0 ? Number(r.stdout.trim()) || 0 : 0;
    if (behind === app.thread(t.id).behind) continue;
    // Not app.updateThread: a new count is not activity, so the time of the thread stays.
    app.db.update("threads", t.id, { behind });
    app.hub.emit({ type: "thread", projectId, threadId: t.id });
  }
}

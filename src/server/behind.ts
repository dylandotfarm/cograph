/**
 * The count of the commits on main that the branch of a thread does not
 * have. The thread view shows "sync main" only when the count is more than 0.
 */
import type { App } from "./app.js";
import { git } from "./git.js";

/** Count the commits again for each open thread of a project. Call it when main or a branch moves. */
export async function countBehind(app: App, projectId: string): Promise<void> {
  if (!app.db.raw.isOpen) return;
  const p = app.project(projectId);
  for (const t of app.threads(projectId)) {
    if (t.state === "merged" || t.state === "archived") continue;
    const r = await git(p.repo, ["rev-list", "--count", `${t.branch}..main`]);
    // The server can stop while git runs.
    if (!app.db.raw.isOpen) return;
    const behind = r.code === 0 ? Number(r.stdout.trim()) || 0 : 0;
    if (behind !== app.thread(t.id).behind) app.updateThread(t.id, { behind });
  }
}

/** Count the commits without a wait; an error goes to the log. */
export function recountBehind(app: App, projectId: string): void {
  countBehind(app, projectId).catch((e) => console.error("count behind main:", e));
}

/**
 * The worker side of an update from the fleet page. The server answers a claim
 * with `update: true`; the worker then pulls and builds its own checkout,
 * reports the result, and exits with RESTART_CODE so that the launcher starts
 * it again with the new build.
 */
import { spawn } from "node:child_process";
import { errorMessage } from "../node/errors.js";
import { RESTART_CODE, checkoutCommit, supervised, updateCheckout } from "../node/update.js";
import { Ok, WorkerClaim } from "../api/types.js";
import { ApiError, die, tryApi } from "./api.js";

/**
 * Ask the server for a job. The server is away for a moment when it starts
 * again after an update, so a failed connection or a gateway error gives null,
 * and the worker asks again. Any other error stops the worker.
 */
export async function claim(body: unknown): Promise<WorkerClaim | null> {
  try {
    return await tryApi("POST", "/api/worker/claim", WorkerClaim, body);
  } catch (e) {
    if (!away(e)) die(errorMessage(e));
    console.error(`${errorMessage(e)}. Trying again.`);
    return null;
  }
}

/** True for an error that says the server is away: no answer, or a gateway error. */
function away(e: unknown): boolean {
  const status = e instanceof ApiError ? e.status : null;
  return status === null || (status >= 502 && status <= 504);
}

/**
 * Call the server, and call again while it is away, for example while it
 * starts again after an update. Another error, or the last try, throws.
 */
export async function whenBack<T>(f: () => Promise<T>, tries = 60, wait = 5000): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await f();
    } catch (e) {
      if (i >= tries || !away(e)) throw e;
      console.error(`${errorMessage(e)}. Trying again.`);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}

/** Send the review package in `out` as the result of a job. Each try makes a new tar stream, because a stream goes only one time. */
export function sendResult(jobId: string, out: string, tries?: number, wait?: number): Promise<unknown> {
  return whenBack(() => {
    const tar = spawn("tar", ["-c", "-C", out, "."]);
    return tryApi("PUT", `/api/worker/result/${jobId}`, Ok, undefined, { data: tar.stdout, type: "application/x-tar" })
      .finally(() => { if (tar.exitCode === null) tar.kill(); });
  }, tries, wait);
}

/** What a worker tells the server about its cograph, in `info` of a claim. */
export async function updateInfo(): Promise<{ commit: string | null; canUpdate: boolean }> {
  const commit = await checkoutCommit();
  return { commit, canUpdate: commit !== null };
}

/** Pull and build cograph, tell the server, and exit to start again when the build changed. */
export async function updateWorker(name: string, running: string | null) {
  console.log(`worker ${name}: the fleet asks for an update. Pulling and building cograph.`);
  try {
    const r = await updateCheckout(running);
    const restart = r.restart ? (supervised() ? true : "manual") : false;
    await whenBack(() => tryApi("POST", "/api/worker/updated", Ok, { name, to: r.to, restart })).catch(() => {});
    if (restart === "manual") console.log(`worker ${name}: built ${r.to}. Start the worker again to run it.`);
    else if (!restart) console.log(`worker ${name}: already up to date at ${r.to}`);
    if (restart === true) process.exit(RESTART_CODE);
  } catch (e) {
    console.error(`worker ${name}: the update failed: ${errorMessage(e)}`);
    await whenBack(() => tryApi("POST", "/api/worker/updated", Ok, { name, error: errorMessage(e) })).catch(() => {});
  }
}

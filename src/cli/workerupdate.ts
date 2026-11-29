/**
 * The worker side of an update from the fleet tab. The server answers a claim
 * with `update: true`; the worker then pulls and builds its own checkout,
 * reports the result, and exits with RESTART_CODE so that the launcher starts
 * it again with the new build.
 */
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
    const status = e instanceof ApiError ? e.status : null;
    if (status !== null && (status < 502 || status > 504)) die(errorMessage(e));
    console.error(`${errorMessage(e)}. Trying again.`);
    return null;
  }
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
    await tryApi("POST", "/api/worker/updated", Ok, { name, to: r.to, restart }).catch(() => {});
    if (restart === "manual") console.log(`worker ${name}: built ${r.to}. Start the worker again to run it.`);
    else if (!restart) console.log(`worker ${name}: already up to date at ${r.to}`);
    if (restart === true) process.exit(RESTART_CODE);
  } catch (e) {
    console.error(`worker ${name}: the update failed: ${errorMessage(e)}`);
    await tryApi("POST", "/api/worker/updated", Ok, { name, error: errorMessage(e) }).catch(() => {});
  }
}

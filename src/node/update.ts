/**
 * Update the cograph checkout of this machine: pull it from its remote, and
 * build it again. The server and each render worker use it.
 *
 * The launcher (bin/cograph) runs `serve`, `demo` and `worker` as a child
 * process. When the child exits with RESTART_CODE, the launcher starts it
 * again, and the new child runs the new build.
 */
import { execFile } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** The root of the cograph checkout that runs this code. */
export const CHECKOUT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** The exit code that tells the launcher to start cograph again. */
export const RESTART_CODE = 75;

/** True when the launcher watches this process and starts it again after RESTART_CODE. */
export function supervised(): boolean {
  return process.env.COGRAPH_SUPERVISED === "1";
}

/** What an update did. */
export interface UpdateResult {
  /** The commit before the update. */
  from: string;
  /** The commit after the update. */
  to: string;
  /** True when the process runs another commit than the checkout has now, so a restart starts the new code. */
  restart: boolean;
}

function run(cmd: string, args: string[], cwd: string, timeout: number): Promise<string> {
  return new Promise((resolve_, reject) => {
    const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
    execFile(cmd, args, { cwd, env, timeout, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (!err) return resolve_(String(stdout).trim());
      const out = (String(stderr) || String(stdout)).trim().split("\n").slice(-6).join("\n");
      reject(new Error(`${cmd} ${args.join(" ")} failed${out ? `: ${out}` : ""}`));
    });
  });
}

/** The length of a commit in a report. A full hash compares; the short form only shows. */
const SHORT = 12;

/** The commit of the checkout in SHORT characters, or null when it is not a git checkout. */
export async function checkoutCommit(root = CHECKOUT): Promise<string | null> {
  if (!existsSync(join(root, ".git"))) return null;
  const head = await run("git", ["rev-parse", "HEAD"], root, 10_000).catch(() => null);
  return head ? head.slice(0, SHORT) : null;
}

/** Build the checkout at `to`. `from` is the commit of the last build; when git cannot compare with it, npm install runs too. */
async function build(root: string, from: string, to: string) {
  const deps = await run("git", ["diff", "--name-only", from, to, "--", "package.json", "package-lock.json"], root, 10_000).catch(() => "unknown");
  if (deps) await run("npm", ["install", "--no-audit", "--no-fund"], root, 10 * 60_000);
  await run("npm", ["run", "build"], root, 10 * 60_000);
}

/**
 * Pull the checkout with a fast-forward, and build it when the pull got new
 * commits. When the build fails, the checkout goes back to the commit before,
 * so a restart does not start a broken build.
 *
 * @param running the commit that this process runs. A restart is necessary when it is not the commit after the update.
 */
export async function updateCheckout(running: string | null, root = CHECKOUT): Promise<UpdateResult> {
  if (!existsSync(join(root, ".git"))) throw new Error(`${root} is not a git checkout, so cograph cannot update it`);
  const dirty = await run("git", ["status", "--porcelain", "--untracked-files=no"], root, 10_000);
  if (dirty) throw new Error(`the checkout at ${root} has local changes. Commit or discard them, then update again`);
  const from = await run("git", ["rev-parse", "HEAD"], root, 10_000);
  await run("git", ["pull", "--ff-only"], root, 5 * 60_000);
  const to = await run("git", ["rev-parse", "HEAD"], root, 10_000);
  const restart = running !== to.slice(0, SHORT);
  // A person can pull by hand while cograph runs. Then the pull gets nothing, but dist/ can be older than the checkout.
  if (to !== from || restart) {
    try {
      // After a pull by hand, the last build is of the commit that runs.
      await build(root, to !== from ? from : running ?? from, to);
    } catch (e) {
      await run("git", ["reset", "--hard", from], root, 60_000);
      await build(root, to, from).catch(() => {});
      throw e;
    }
  }
  return { from: from.slice(0, SHORT), to: to.slice(0, SHORT), restart };
}

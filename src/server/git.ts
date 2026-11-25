/**
 * Git operations, through the git command.
 */
import { execFile, execFileSync } from "node:child_process";

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

const ENV = {
  ...process.env,
  GIT_TERMINAL_PROMPT: "0",
  GIT_AUTHOR_NAME: process.env.GIT_AUTHOR_NAME ?? "cograph",
  GIT_AUTHOR_EMAIL: process.env.GIT_AUTHOR_EMAIL ?? "cograph@localhost",
  GIT_COMMITTER_NAME: process.env.GIT_COMMITTER_NAME ?? "cograph",
  GIT_COMMITTER_EMAIL: process.env.GIT_COMMITTER_EMAIL ?? "cograph@localhost",
};

export function git(cwd: string, args: string[], env: Record<string, string> = {}): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile("git", args, { cwd, env: { ...ENV, ...env }, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

/** Run git and throw when it fails. Returns stdout without the last newline. */
export async function gitOk(cwd: string, args: string[], env: Record<string, string> = {}): Promise<string> {
  const r = await git(cwd, args, env);
  if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${(r.stderr || r.stdout).trim()}`);
  return r.stdout.replace(/\n$/, "");
}

export function gitSync(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, env: ENV, encoding: "utf8" }).replace(/\n$/, "");
}

/** An author identity for git, from a cograph user or agent name. */
export function authorEnv(name: string): Record<string, string> {
  const email = `${name.toLowerCase().replace(/[^a-z0-9]+/g, ".")}@cograph.local`;
  return { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email };
}

/**
 * Check a ref or a commit that came from outside the server. A value that
 * starts with "-" would be a git option, so it is refused, and so is each
 * character that a ref name cannot have.
 */
export function safeRef(ref: string): string {
  if (!/^[A-Za-z0-9_][A-Za-z0-9._/^~-]{0,199}$/.test(ref) || ref.includes("..") || ref.includes("//")) {
    throw Object.assign(new Error(`"${ref}" is not a ref or a commit`), { status: 400 });
  }
  return ref;
}

export async function headSha(cwd: string, ref = "HEAD"): Promise<string> {
  return gitOk(cwd, ["rev-parse", ref]);
}

export async function isDirty(cwd: string): Promise<string[]> {
  const out = await gitOk(cwd, ["status", "--porcelain", "--untracked-files=all"]);
  return out ? out.split("\n").map((l) => l.slice(3)) : [];
}

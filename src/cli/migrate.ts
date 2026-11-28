/**
 * `cograph migrate`: move the server of this machine to another machine, or
 * to another data directory. See src/server/migrate.ts for the pack.
 */
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { join, resolve } from "node:path";
import { PassThrough, type Writable } from "node:stream";
import { die } from "./api.js";
import { errorMessage } from "../node/errors.js";
import { openLibraryChanges, pack, serverAnswers, unpack, type UnpackResult } from "../server/migrate.js";

const USAGE = `usage:
  cograph migrate to <ssh host> [--remote-home DIR] [--remote-cograph CMD] [--force]
  cograph migrate pack [-o file.tar]
  cograph migrate unpack <file.tar | -> [--force]
Each command also takes --home DIR (default: $COGRAPH_HOME or ~/.cograph). Stop the server first.`;

export interface MigrateArgs {
  words: string[];
  flags: Record<string, string | boolean | string[]>;
}

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

function homeOf(flags: MigrateArgs["flags"]): string {
  return resolve(str(flags.home) ?? process.env.COGRAPH_HOME ?? join(process.env.HOME ?? "", ".cograph"));
}

/** Quote a word for a POSIX shell. */
function shq(s: string): string {
  return /^[A-Za-z0-9_./:=@%+-]+$/.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`;
}

/** Stop when the server of `home` runs. A server that runs can change the files while the pack reads them. */
async function refuseRunning(home: string, live: boolean) {
  const url = await serverAnswers(home);
  if (url && !live) die(`the server of ${home} answers at ${url}. Stop it first, so that no agent writes while the files move. Use --live to copy anyway.`);
}

function warnLibrary(home: string) {
  const open = openLibraryChanges(home);
  if (open.length) process.stderr.write(`cograph: the pack does not hold the open library changes (${open.join(", ")}). Their worktrees are in the cograph checkout of this machine. Approve or drop them here first.\n`);
}

/** A stream that counts the bytes through it, and shows the count on a terminal. */
function counter(): { stream: PassThrough; stop: () => void; count: () => number } {
  let n = 0;
  const stream = new PassThrough();
  stream.on("data", (d: Buffer) => { n += d.length; });
  const tick = process.stderr.isTTY ? setInterval(() => process.stderr.write(`\rcograph: ${(n / 1e6).toFixed(0)} MB sent`), 1000) : null;
  return { stream, count: () => n, stop: () => { if (tick) { clearInterval(tick); process.stderr.write("\n"); } } };
}

/** Write a pack to `out`. Returns the count of bytes. An abort of `signal` stops the tar of the pack. */
async function packTo(home: string, out: Writable, signal?: AbortSignal): Promise<number> {
  const c = counter();
  // Listen before the pack starts: a reader that stops early closes `out` while the pack runs.
  const closed = out === process.stdout ? Promise.resolve() : new Promise<void>((r) => { out.once("close", r); out.once("error", () => r()); });
  c.stream.pipe(out);
  try {
    await pack(home, c.stream, { signal });
  } finally {
    c.stream.end();
    c.stop();
  }
  await closed;
  return c.count();
}

async function cmdPack(a: MigrateArgs): Promise<number> {
  const home = homeOf(a.flags);
  await refuseRunning(home, a.flags.live === true);
  warnLibrary(home);
  const file = str(a.flags.o);
  if (!file && process.stdout.isTTY) die("give a file with -o, or send the pack to a pipe");
  const bytes = await packTo(home, file && file !== "-" ? createWriteStream(file) : process.stdout);
  process.stderr.write(`cograph: packed ${home} (${(bytes / 1e6).toFixed(1)} MB)${file && file !== "-" ? ` into ${file}` : ""}.\n`);
  return 0;
}

function report(r: UnpackResult): void {
  console.log(`cograph: unpacked the server of ${r.from.host} (${r.from.home}) into ${r.home}.`);
  console.log(`  ${r.rows} database rows, ${r.links} asset links, ${r.worktrees} worktrees and ${r.sessions} agent session folders point to the new place.`);
  if (r.before) console.log(`  the old contents of ${r.home} are in ${r.before}.`);
  console.log("Next:");
  console.log(`  1. Start the server here: cograph serve${r.home === resolve(join(process.env.HOME ?? "", ".cograph")) ? "" : ` --home ${shq(r.home)}`}`);
  console.log("  2. Run `cograph fleet` for the new address. The join token and the logins did not change.");
  console.log(`  3. On each other machine, run \`cograph join --server <new address> --token <join token>\`, and start the workers again with the new address.`);
  console.log(`  4. Do not start the old server on ${r.from.host} again: two servers with one history go apart.`);
}

async function cmdUnpack(a: MigrateArgs): Promise<number> {
  const file = a.words[1];
  if (!file) die(USAGE);
  if (file !== "-" && !existsSync(file)) die(`no file ${file}`);
  const home = homeOf(a.flags);
  await refuseRunning(home, false);
  const r = await unpack(file === "-" ? process.stdin : createReadStream(file), home, { force: a.flags.force === true });
  report(r);
  return 0;
}

export interface Sent {
  /** The exit code of the command on the other side. */
  code: number;
  bytes: number;
  /** The error of the pack on this machine, if the pack failed before the other side stopped. */
  error: unknown;
}

/**
 * Pack `home` into the stdin of the command `argv`, and wait for it. When the
 * command stops first, the pack stops too, and the code of the command tells
 * what went wrong. When the pack fails first, the command stops.
 */
export async function sendPack(home: string, argv: string[]): Promise<Sent> {
  const child = spawn(argv[0], argv.slice(1), { stdio: ["pipe", "inherit", "inherit"] });
  const ac = new AbortController();
  let packed = false, cut = false;
  const done = new Promise<number>((r) => {
    child.once("close", (code) => { if (!packed) { cut = true; ac.abort(); } r(code ?? 1); });
    child.once("error", () => { ac.abort(); r(127); });
  });
  child.stdin.on("error", () => { /* the command stopped; its code says why */ });
  let error: unknown = null;
  const bytes = await packTo(home, child.stdin, ac.signal).then(
    (b) => { packed = true; return b; },
    (e: unknown) => { packed = true; if (!ac.signal.aborted) { error = e; child.kill(); } return 0; },
  );
  const code = await done;
  if (cut && code === 0) error = new Error(`${argv[0]} stopped before the pack ended`);
  return { code, bytes, error };
}

/** Pack the server of this machine, and unpack it on `host` through ssh. */
async function cmdTo(a: MigrateArgs): Promise<number> {
  const host = a.words[1];
  if (!host) die(USAGE);
  const home = homeOf(a.flags);
  await refuseRunning(home, a.flags.live === true);
  warnLibrary(home);
  const remote = ["migrate", "unpack", "-"];
  const rhome = str(a.flags["remote-home"]);
  if (rhome) remote.push("--home", rhome);
  if (a.flags.force === true) remote.push("--force");
  // --remote-cograph is shell words, for example "node ~/cograph/bin/cograph".
  const cmd = `${str(a.flags["remote-cograph"]) ?? "cograph"} ${remote.map(shq).join(" ")}`;
  const r = await sendPack(home, ["ssh", host, cmd]);
  if (r.error) die(`the pack on this machine failed: ${errorMessage(r.error)}. The server on this machine did not change.`);
  if (r.code !== 0) die(`the unpack on ${host} failed (code ${r.code}). The server on this machine did not change.`);
  process.stderr.write(`cograph: sent ${(r.bytes / 1e6).toFixed(1)} MB to ${host}. The data on this machine did not change.\n`);
  return 0;
}

export async function cmdMigrate(a: MigrateArgs): Promise<number> {
  try {
    switch (a.words[0]) {
      case "to": return await cmdTo(a);
      case "pack": return await cmdPack(a);
      case "unpack": return await cmdUnpack(a);
      default: die(USAGE);
    }
  } catch (e) {
    die(errorMessage(e));
  }
}

/**
 * Migrate: a pack of one data directory, unpacked into a new place, gives a
 * server whose rows, asset links, worktrees and agent sessions all point to
 * the new place.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createReadStream, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { App, PKG_ROOT, type Config } from "../src/server/app.ts";
import { claudeFolderOf, pack, replacePath, unpack } from "../src/server/migrate.ts";
import { sendPack } from "../src/cli/migrate.ts";

const root = mkdtempSync(join(tmpdir(), "cograph-migrate-test-"));
after(() => rmSync(root, { recursive: true, force: true }));
const oldHome = join(root, "old", ".cograph");
const newHome = join(root, "new machine", ".cograph");
const oldClaude = join(root, "old-claude"), newClaude = join(root, "new-claude");

function config(home: string): Config {
  return {
    home, host: "127.0.0.1", port: 0, model: null, reviewerModel: null, claudePath: null, autoReview: false, maxAutoRounds: 0,
    renderSlots: 1, localWorker: false, agents: false, library: join(PKG_ROOT, "library"),
  };
}

/** A server with one project, one thread, one asset link and one agent session. Returns the thread and a login token. */
async function oldServer() {
  const app = new App(config(oldHome));
  const owner = app.join("old");
  const actor = { kind: "person" as const, name: owner.name, userId: owner.id };
  const p = await app.createProject("move", "empty", actor);
  const t = await app.createThread(p.id, { title: "move me" }, actor);
  const { hash } = app.store.putBytes(new TextEncoder().encode("pixels"));
  execFileSync("ln", ["-s", app.store.pathOf(hash), join(t.worktree, "linked.png")]);
  app.db.update("threads", t.id, { session_id: "sess-1" });
  const folder = join(oldClaude, claudeFolderOf(t.worktree));
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "sess-1.jsonl"), JSON.stringify({ cwd: t.worktree, sessionId: "sess-1" }) + "\n");
  app.db.close();
  return { t, login: owner.token };
}

test("a pack unpacked into a new place points each path to the new place", async () => {
  const { t, login } = await oldServer();
  const file = join(root, "pack.tar");
  const out = createWriteStream(file);
  const m = await pack(oldHome, out, { claudeDir: oldClaude });
  out.end();
  await new Promise((r) => out.on("close", r));
  assert.equal(m.claude.length, 1);

  const r = await unpack(createReadStream(file), newHome, { claudeDir: newClaude });
  assert.equal(r.from.home, oldHome);
  assert.equal(r.worktrees, 1);
  assert.equal(r.sessions, 1);
  assert.ok(r.links >= 1);
  assert.ok(!existsSync(join(newHome, ".migrate")));

  const wt = t.worktree.replace(oldHome, newHome);
  // The asset link points into the new store.
  assert.ok(readlinkSync(join(wt, "linked.png")).startsWith(join(newHome, "store")));
  assert.equal(readFileSync(join(wt, "linked.png"), "utf8"), "pixels");
  // Git knows the worktree in its new place, and the worktree knows its repository.
  const repo = join(newHome, "projects", t.project_id, "repo");
  assert.match(execFileSync("git", ["-C", repo, "worktree", "list"], { encoding: "utf8" }), new RegExp(wt.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.equal(execFileSync("git", ["-C", wt, "rev-parse", "--abbrev-ref", "HEAD"], { encoding: "utf8" }).trim(), t.branch);
  // The session is in the folder of the new path, and its lines name the new path.
  const session = join(newClaude, claudeFolderOf(wt), "sess-1.jsonl");
  assert.equal(JSON.parse(readFileSync(session, "utf8")).cwd, wt);

  // The server on the new place reads the thread, with its session.
  const app = new App(config(newHome));
  try {
    const row = app.thread(t.id);
    assert.equal(row.worktree, wt);
    assert.equal(row.session_id, "sess-1");
    assert.ok(app.projects().every((p) => p.repo.startsWith(newHome)));
    // A login of the old server is a login of the new one.
    assert.equal(app.actorFor(login)?.name, "old");
  } finally {
    app.db.close();
  }
});

test("an unpack does not replace a data directory that holds work, unless it is forced", async () => {
  const file = join(root, "pack2.tar");
  const out = createWriteStream(file);
  await pack(oldHome, out, { claudeDir: oldClaude });
  out.end();
  await new Promise((r) => out.on("close", r));
  await assert.rejects(unpack(createReadStream(file), newHome, { claudeDir: newClaude }), /holds projects or threads already/);
  const r = await unpack(createReadStream(file), newHome, { claudeDir: newClaude, force: true });
  assert.ok(r.before && existsSync(join(r.before, "cograph.sqlite")));
  assert.ok(readdirSync(join(root, "new machine")).every((n) => !n.includes(".incoming-")));
});

test("a path matches as a whole path, not as the start of a sibling", () => {
  const text = `{"cwd":"/a/.cograph/projects/x","other":"/a/.cograph-dev/y","home":"/a/.cograph"}\ngitdir: /a/.cograph/projects/x/.git\n`;
  assert.equal(replacePath(text, "/a/.cograph", "/b/.cograph"),
    `{"cwd":"/b/.cograph/projects/x","other":"/a/.cograph-dev/y","home":"/b/.cograph"}\ngitdir: /b/.cograph/projects/x/.git\n`);
});

test("a pack leaves out the Claude folders of a sibling data directory", async () => {
  mkdirSync(join(oldClaude, `${claudeFolderOf(oldHome)}-dev-projects-x`), { recursive: true });
  const out = createWriteStream(join(root, "pack3.tar"));
  const m = await pack(oldHome, out, { claudeDir: oldClaude });
  out.end();
  assert.ok(m.claude.length > 0);
  assert.ok(m.claude.every((f) => !f.includes("-dev-")));
});

test("migrate to stops, with the code of the other side, when the other side stops first", async () => {
  // A big file, so that the pack is still running when the other side stops.
  writeFileSync(join(oldHome, "store", "big.bin"), Buffer.alloc(20 * 1024 * 1024, 7));
  const at = Date.now();
  const now = await sendPack(oldHome, ["sh", "-c", "exit 3"]);
  assert.equal(now.code, 3);
  assert.equal(now.error, null);
  const later = await sendPack(oldHome, ["sh", "-c", "sleep 0.3; echo 'cograph: command not found' >&2; exit 127"]);
  assert.equal(later.code, 127);
  const early = await sendPack(oldHome, ["sh", "-c", "head -c 1000 >/dev/null; exit 0"]);
  assert.match(String(early.error), /stopped before the pack ended/);
  assert.ok(Date.now() - at < 30_000);
  const ok = await sendPack(oldHome, ["sh", "-c", `cat > '${join(root, "sent.tar")}'`]);
  assert.equal(ok.code, 0);
  assert.equal(ok.error, null);
  assert.ok(ok.bytes > 20 * 1024 * 1024);
});

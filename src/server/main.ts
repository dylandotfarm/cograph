/**
 * Start the cograph server: `cograph serve`.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join, resolve } from "node:path";
import { App, PKG_ROOT, cleanName, type Config } from "./app.js";
import { Fleet } from "./fleet.js";
import { ProjectAgents } from "./projectagent.js";
import { Agents } from "./agent.js";
import { Renders } from "./renders.js";
import { Review } from "./review.js";
import { Merges } from "./merge.js";
import { recountBehind } from "./behind.js";
import { startHttp, type Services } from "./http.js";
import { Space } from "./space.js";
import { haveFfmpeg } from "../node/media.js";
import { errorMessage } from "../node/errors.js";
import { startServerProbe } from "./tools.js";
import { startUpdates } from "./update.js";
import { RESTART_CODE } from "../node/update.js";

export function defaultHome(): string {
  return process.env.COGRAPH_HOME ?? join(homedir(), ".cograph");
}

export interface ServeOptions extends Partial<Config> {
  demo?: boolean;
  quiet?: boolean;
}

function configOf(opts: ServeOptions): Config {
  return {
    home: resolve(opts.home ?? defaultHome()),
    host: opts.host ?? "127.0.0.1",
    port: opts.port ?? 4170,
    model: opts.model ?? process.env.COGRAPH_MODEL ?? null,
    reviewerModel: opts.reviewerModel ?? process.env.COGRAPH_REVIEWER_MODEL ?? null,
    claudePath: opts.claudePath ?? process.env.COGRAPH_CLAUDE ?? null,
    autoReview: opts.autoReview ?? true,
    maxAutoRounds: opts.maxAutoRounds ?? 2,
    renderSlots: opts.renderSlots ?? 2,
    localWorker: opts.localWorker ?? true,
    agents: opts.agents ?? true,
    library: resolve(opts.library ?? process.env.COGRAPH_LIBRARY ?? join(PKG_ROOT, "library")),
  };
}

/** Make the services of the server, and connect each one to the services that it calls. */
function services(app: App, hostFlag: string | null): Services {
  const agents = app.config.agents ? new Agents(app) : null;
  const renders = new Renders(app);
  const review = new Review(app, renders);
  const merges = new Merges(app);
  // Main can move while the server is off.
  for (const p of app.projects()) recountBehind(app, p.id);
  review.merges = merges;
  const space = new Space(app, renders);
  review.space = space;
  renders.onRequested = (r, actor) => { try { space.addRender(r, actor); } catch (e) { console.error("space:", e); } };
  const fleet = new Fleet(app, hostFlag);
  const core = { app, agents, renders, review, merges, space, fleet };
  return { ...core, projectAgents: new ProjectAgents(core) };
}

/** The addresses to listen on for the serve mode of the fleet. */
async function startHosts(fleet: Fleet): Promise<string[]> {
  try {
    return (await fleet.plan(fleet.mode())).hosts;
  } catch (e) {
    // The fleet was on the tailnet, and tailscale is not up now. Serve on this machine until it is.
    console.error(`cograph: ${errorMessage(e)} cograph serves on 127.0.0.1 only.`);
    return ["127.0.0.1"];
  }
}

/**
 * The login token of the person who runs the server. That person is the
 * client of this machine. An older database made that client with no host;
 * it gets the host of this machine.
 */
function ownerLogin(app: App): string {
  const host = cleanName(hostname()) || "server";
  if (!app.db.get("SELECT id FROM users WHERE host = ?", host)) {
    const old = app.db.get<{ id: string }>("SELECT id FROM users WHERE host IS NULL ORDER BY created LIMIT 1");
    if (old) app.db.run("UPDATE users SET host = ? WHERE id = ?", host, old.id);
  }
  const loginFile = join(app.config.home, "owner-login.json");
  if (existsSync(loginFile) && app.actorFor(JSON.parse(readFileSync(loginFile, "utf8")).token)) {
    return JSON.parse(readFileSync(loginFile, "utf8")).token;
  }
  const c = app.join(host, process.env.COGRAPH_OWNER);
  writeFileSync(loginFile, JSON.stringify({ name: c.name, token: c.token }, null, 2), { mode: 0o600 });
  return c.token;
}

async function printStart(s: Services, url: string, login: string | null) {
  const { config } = s.app;
  console.log(`cograph is serving at ${url}`);
  console.log(`  data: ${config.home}`);
  console.log(`  agents: ${config.agents ? "on" : "off"}, automated review: ${config.autoReview && config.agents ? "on" : "off"}`);
  if (login) console.log(`  open: ${url}/?token=${login}`);
  const info = await s.fleet.info();
  console.log(`  fleet: ${info.mode} at ${info.url}; other machines join with the join token ${info.token}`);
}

export async function serve(opts: ServeOptions = {}) {
  if (!haveFfmpeg()) throw new Error("cograph needs ffmpeg and ffprobe on the PATH");
  const config = configOf(opts);
  mkdirSync(config.home, { recursive: true });
  // A background job that fails must not stop the server for everybody.
  if (!process.listenerCount("unhandledRejection")) process.on("unhandledRejection", (e) => console.error("cograph: an unhandled error:", e));
  const app = new App(config);
  const s = services(app, opts.host ?? null);
  const stopProbe = startServerProbe(app);
  await startUpdates(s);
  const server = await startHttp(s, await startHosts(s.fleet));
  s.fleet.listener = server;

  const login: string | null = ownerLogin(app);
  const url = `http://127.0.0.1:${config.port}`;
  // The command line of this machine reads the address and the token from here.
  writeFileSync(join(config.home, "client.json"), JSON.stringify({ url, token: login }, null, 2), { mode: 0o600 });

  if (opts.demo && app.projects().length === 0) {
    const owner = app.users()[0];
    await app.createProject("cograph demo", "demo", { kind: "person", name: owner.name, userId: owner.id });
  }
  if (!opts.quiet) await printStart(s, url, login);

  let stopping = false;
  const stop = async (code = 0) => {
    // A terminal sends Ctrl+C to the launcher and to this process, and the launcher can send a signal too.
    if (stopping) return;
    stopping = true;
    stopProbe();
    await s.agents?.stopAll();
    server.close();
    app.db.close();
    process.exit(code);
  };
  s.fleet.restart = () => void stop(RESTART_CODE);
  process.on("SIGINT", () => void stop());
  process.on("SIGTERM", () => void stop());
  return { ...s, server, url, login };
}

/**
 * Start the cograph server: `cograph serve`.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join, resolve } from "node:path";
import { App, cleanName, type Config } from "./app.js";
import { Fleet } from "./fleet.js";
import { FleetChat } from "./fleetchat.js";
import { Agents } from "./agent.js";
import { Renders } from "./renders.js";
import { Review } from "./review.js";
import { Merges } from "./merge.js";
import { startHttp } from "./http.js";
import { Space } from "./space.js";
import { haveFfmpeg } from "../node/media.js";
import { errorMessage } from "./errors.js";

export function defaultHome(): string {
  return process.env.COGRAPH_HOME ?? join(homedir(), ".cograph");
}

export interface ServeOptions extends Partial<Config> {
  demo?: boolean;
  quiet?: boolean;
}

export async function serve(opts: ServeOptions = {}) {
  if (!haveFfmpeg()) throw new Error("cograph needs ffmpeg and ffprobe on the PATH");
  const config: Config = {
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
  };
  mkdirSync(config.home, { recursive: true });
  // A background job that fails must not stop the server for everybody.
  if (!process.listenerCount("unhandledRejection")) process.on("unhandledRejection", (e) => console.error("cograph: an unhandled error:", e));
  const app = new App(config);
  const agents = config.agents ? new Agents(app) : null;
  const renders = new Renders(app);
  const review = new Review(app, renders);
  const merges = new Merges(app);
  review.merges = merges;
  const space = new Space(app, renders);
  review.space = space;
  renders.onRequested = (r, actor) => { try { space.addRender(r, actor); } catch (e) { console.error("space:", e); } };
  const fleet = new Fleet(app, opts.host ?? null);
  const fleetChat = new FleetChat(app, fleet);
  let hosts: string[];
  try {
    hosts = (await fleet.plan(fleet.mode())).hosts;
  } catch (e) {
    // The fleet was on the tailnet, and tailscale is not up now. Serve on this machine until it is.
    console.error(`cograph: ${errorMessage(e)} cograph serves on 127.0.0.1 only.`);
    hosts = ["127.0.0.1"];
  }
  const server = await startHttp({ app, agents, renders, review, merges, space, fleet, fleetChat }, hosts);
  fleet.listener = server;

  // The person who runs the server is the client of this machine. An older
  // database made that client with no host; it gets the host of this machine.
  const host = cleanName(hostname()) || "server";
  if (!app.db.get("SELECT id FROM users WHERE host = ?", host)) {
    const old = app.db.get<{ id: string }>("SELECT id FROM users WHERE host IS NULL ORDER BY created LIMIT 1");
    if (old) app.db.run("UPDATE users SET host = ? WHERE id = ?", host, old.id);
  }
  let login: string | null = null;
  const loginFile = join(config.home, "owner-login.json");
  if (existsSync(loginFile) && app.actorFor(JSON.parse(readFileSync(loginFile, "utf8")).token)) {
    login = JSON.parse(readFileSync(loginFile, "utf8")).token;
  } else {
    const c = app.join(host, process.env.COGRAPH_OWNER);
    writeFileSync(loginFile, JSON.stringify({ name: c.name, token: c.token }, null, 2), { mode: 0o600 });
    login = c.token;
  }
  const url = `http://127.0.0.1:${config.port}`;
  // The command line of this machine reads the address and the token from here.
  writeFileSync(join(config.home, "client.json"), JSON.stringify({ url, token: login }, null, 2), { mode: 0o600 });

  if (opts.demo && app.projects().length === 0) {
    const owner = app.users()[0];
    await app.createProject("cograph demo", "demo", { kind: "person", name: owner.name, userId: owner.id });
  }

  if (!opts.quiet) {
    console.log(`cograph is serving at ${url}`);
    console.log(`  data: ${config.home}`);
    console.log(`  agents: ${config.agents ? "on" : "off"}, automated review: ${config.autoReview && config.agents ? "on" : "off"}`);
    if (login) console.log(`  open: ${url}/?token=${login}`);
    const info = await fleet.info();
    console.log(`  fleet: ${info.mode} at ${info.url}; other machines join with the join token ${info.token}`);
  }

  const stop = async () => {
    await agents?.stopAll();
    server.close();
    app.db.close();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  return { app, server, url, login, agents, renders, review, merges, space, fleet, fleetChat };
}

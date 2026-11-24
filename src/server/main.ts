/**
 * Start the cograph server: `cograph serve`.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { App, type Config } from "./app.js";
import { Agents } from "./agent.js";
import { Renders } from "./renders.js";
import { Review } from "./review.js";
import { Merges } from "./merge.js";
import { startHttp } from "./http.js";
import { Space } from "./space.js";
import { haveFfmpeg } from "../node/media.js";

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
  const server = await startHttp({ app, agents, renders, review, merges, space });

  // The first start makes an owner for the person who runs the server.
  let login: string | null = null;
  const loginFile = join(config.home, "owner-login.json");
  if (app.users().length === 0) {
    const name = (process.env.COGRAPH_OWNER ?? userInfo().username ?? "owner").replace(/[^A-Za-z0-9_.-]/g, "") || "owner";
    const { token } = app.addUser(name, "owner");
    writeFileSync(loginFile, JSON.stringify({ name, token }, null, 2), { mode: 0o600 });
    login = token;
  } else if (existsSync(loginFile)) {
    login = JSON.parse(readFileSync(loginFile, "utf8")).token;
  }
  const url = `http://${config.host === "0.0.0.0" ? "127.0.0.1" : config.host}:${config.port}`;
  // The command line of this machine reads the address and the token from here.
  writeFileSync(join(config.home, "client.json"), JSON.stringify({ url, token: login }, null, 2), { mode: 0o600 });

  if (opts.demo && app.projects().length === 0) {
    const owner = app.users()[0];
    await app.createProject("cograph demo", "demo", { kind: "person", name: owner.name, role: "owner", userId: owner.id });
  }

  if (!opts.quiet) {
    console.log(`cograph is serving at ${url}`);
    console.log(`  data: ${config.home}`);
    console.log(`  agents: ${config.agents ? "on" : "off"}, automated review: ${config.autoReview && config.agents ? "on" : "off"}`);
    if (login) console.log(`  open: ${url}/?token=${login}`);
  }

  const stop = async () => {
    await agents?.stopAll();
    server.close();
    app.db.close();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  return { app, server, url, login, agents, renders, review, merges, space };
}

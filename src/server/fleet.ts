/**
 * The fleet: the machines that work on the projects of this server.
 *
 * A machine joins with the join token of the fleet. The server then gives it
 * a login token of its own (see App.join). The fleet also sets how the server
 * is served: on this machine only, on the local network, or on the tailnet.
 */
import { execFile } from "node:child_process";
import { networkInterfaces, hostname } from "node:os";
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { App } from "./app.js";
import { HttpError } from "./app.js";
import type { FleetInfo, ServeMode, Tailscale } from "../api/types.js";
import { CHECKOUT } from "../node/update.js";

export type { FleetInfo, ServeMode, Tailscale };
export const SERVE_MODES: ServeMode[] = ["localhost", "lan", "tailscale"];

/** The HTTP listeners of the server. http.ts makes it. */
export interface Listener {
  hosts: string[];
  listen(hosts: string[]): Promise<void>;
  close(): void;
}

/** A join token gives access to the agents of the server, and they run commands on it. So the token must be hard to guess. */
const TOKEN_RE = /^[A-Za-z0-9_.~-]{16,128}$/;

export class Fleet {
  listener: Listener | null = null;
  /** The cograph checkout that an update pulls and builds: the one that runs this server. */
  checkout = CHECKOUT;
  /** True while the server pulls and builds an update. */
  updating = false;
  /** Stop the server, and tell the launcher to start it again. main.ts sets it. */
  restart: (() => void) | null = null;
  /** The address that `--host` gave, if it did. It wins over the mode setting until a person changes the mode. */
  private hostFlag: string | null;

  constructor(readonly app: App, hostFlag: string | null = null) {
    this.hostFlag = hostFlag;
  }

  // ------------------------------------------------------------ the join token

  token(): string {
    let t = this.app.db.setting("fleet_token");
    if (!t) {
      t = `cgf_${randomBytes(16).toString("hex")}`;
      this.app.db.setSetting("fleet_token", t);
    }
    return t;
  }

  /** Set the join token, or make a random one. Clients that joined before keep their logins. */
  setToken(token?: string | null): string {
    const t = token?.trim() || `cgf_${randomBytes(16).toString("hex")}`;
    if (!TOKEN_RE.test(t)) throw new HttpError(400, "a join token has 16 to 128 letters, digits, '.', '-', '_' or '~'");
    if (t.startsWith("cgu_") || t.startsWith("cgt_")) throw new HttpError(400, "a join token cannot start with cgu_ or cgt_; those are login tokens");
    this.app.db.setSetting("fleet_token", t);
    this.app.hub.emit({ type: "fleet" });
    return t;
  }

  /** True when `t` is the join token. */
  isToken(t: string | null): boolean {
    if (!t) return false;
    const a = Buffer.from(t), b = Buffer.from(this.token());
    return a.length === b.length && timingSafeEqual(a, b);
  }

  // ------------------------------------------------------------ how the server is served

  mode(): ServeMode | "custom" {
    if (this.hostFlag) {
      if (this.hostFlag === "0.0.0.0" || this.hostFlag === "::") return "lan";
      if (isLoopback(this.hostFlag)) return "localhost";
      return "custom";
    }
    const m = this.app.db.setting("serve_mode") as ServeMode | null;
    return m && SERVE_MODES.includes(m) ? m : "localhost";
  }

  /**
   * The addresses to listen on for a mode, and the address that other machines
   * use. The server always listens on 127.0.0.1 too: the agents and the
   * command line of this machine use it.
   */
  async plan(mode: ServeMode | "custom"): Promise<{ hosts: string[]; publicHost: string }> {
    if (mode === "custom") {
      const h = this.hostFlag!;
      return { hosts: isLoopback(h) ? [h] : ["127.0.0.1", h], publicHost: h };
    }
    if (mode === "lan") return { hosts: ["0.0.0.0"], publicHost: lanAddress() ?? hostname() };
    if (mode === "tailscale") {
      const ts = await tailscale();
      if (!ts.running || !ts.ip) throw new HttpError(409, `tailscale is not ready on this machine: ${ts.error ?? "it is not running"}. Run \`tailscale up\`, then try again.`);
      return { hosts: ["127.0.0.1", ts.ip], publicHost: ts.dnsName ?? ts.ip };
    }
    return { hosts: ["127.0.0.1"], publicHost: "127.0.0.1" };
  }

  /** Serve the server in a new mode. The listeners change while the server runs. */
  async setMode(mode: ServeMode): Promise<FleetInfo> {
    if (!SERVE_MODES.includes(mode)) throw new HttpError(400, `the mode must be ${SERVE_MODES.join(", ")}`);
    const { hosts } = await this.plan(mode);
    if (this.listener) await this.listener.listen(hosts);
    this.hostFlag = null;
    this.app.db.setSetting("serve_mode", mode);
    this.app.hub.emit({ type: "fleet" });
    return this.info();
  }

  async url(ts?: Tailscale): Promise<string> {
    const mode = this.mode();
    const publicHost = mode === "tailscale" && ts
      ? (ts.running && ts.ip ? ts.dnsName ?? ts.ip : "127.0.0.1")
      : (await this.plan(mode).catch(() => ({ publicHost: "127.0.0.1" }))).publicHost;
    return `http://${publicHost.includes(":") ? `[${publicHost}]` : publicHost}:${this.app.config.port}`;
  }

  /** What the fleet panel shows. */
  async info(): Promise<FleetInfo> {
    const ts = await tailscale();
    const url = await this.url(ts);
    const token = this.token();
    return {
      mode: this.mode(),
      url,
      token,
      listening: this.listener?.hosts ?? [],
      lan: lanAddress(),
      tailscale: ts,
      join: `${url}/?token=${encodeURIComponent(token)}`,
      commands: {
        web: `${url}/?token=${token}`,
        worker: `cograph worker --server ${url} --token ${token}`,
        terminal: `cograph join --server ${url} --token ${token}`,
      },
    };
  }
}

function isLoopback(h: string): boolean {
  return h === "localhost" || h === "::1" || h.startsWith("127.");
}

/** The first IPv4 address of this machine on a local network. */
export function lanAddress(): string | null {
  for (const [name, list] of Object.entries(networkInterfaces())) {
    if (/^(tailscale|docker|br-|veth|virbr|lo)/.test(name)) continue;
    for (const a of list ?? []) {
      if (a.family !== "IPv4" || a.internal) continue;
      // 100.64.0.0/10 is the address range of a tailnet.
      const [x, y] = a.address.split(".").map(Number);
      if (x === 100 && y >= 64 && y < 128) continue;
      return a.address;
    }
  }
  return null;
}

/** The tailscale state of this machine, from `tailscale status --json`. */
export function tailscale(): Promise<Tailscale> {
  return new Promise((resolve) => {
    execFile("tailscale", ["status", "--json"], { timeout: 4000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
      if (err && !stdout) return resolve({ running: false, ip: null, dnsName: null, error: err.code === "ENOENT" ? "tailscale is not installed" : String(err.message).split("\n")[0] });
      try {
        const j = JSON.parse(stdout);
        const ips: string[] = j.Self?.TailscaleIPs ?? j.TailscaleIPs ?? [];
        const ip = ips.find((x) => x.includes(".")) ?? ips[0] ?? null;
        const dns = String(j.Self?.DNSName ?? "").replace(/\.$/, "") || null;
        const running = j.BackendState === "Running";
        resolve({ running, ip, dnsName: dns, error: running ? undefined : `the state is ${j.BackendState}` });
      } catch {
        resolve({ running: false, ip: null, dnsName: null, error: "cannot read the tailscale status" });
      }
    });
  });
}

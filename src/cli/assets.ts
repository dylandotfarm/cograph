/**
 * `cograph assets`: the asset store of the project, for an agent. It lists
 * the files, downloads a batch of them, and removes the files that nothing uses.
 *
 *   cograph assets [<filters>] [--json]              the files of the store
 *   cograph assets get [<filters>] [<hash>...] --out <dir>
 *   cograph assets cleanup [<filters>] [<hash>...] [--dry-run]
 *
 * The filters are --kind image|video|audio|text, --ext <ext> and --unused.
 */
import * as z from "zod/mini";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { StoreAsset } from "../api/types.js";
import { pickAssets, type AssetQuery, type Kind } from "../api/assetfilter.js";
import { api, die, download } from "./api.js";

const USAGE = `usage:
  cograph assets [--kind image|video|audio|text] [--ext psd] [--unused] [--json]
  cograph assets get [<filters>] [<hash>...] --out <dir>
  cograph assets cleanup [<filters>] [<hash>...] [--dry-run]`;

const KINDS: Kind[] = ["image", "video", "audio", "text"];

export interface AssetsArgs {
  words: string[];
  flags: Record<string, unknown>;
  project: string;
}

function size(n: number): string {
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function queryOf(flags: Record<string, unknown>, hashes: string[]): AssetQuery {
  const kind = flags.kind;
  if (kind !== undefined && !KINDS.includes(kind as Kind)) die(`--kind is one of ${KINDS.join(", ")}`);
  return {
    kind: kind as Kind | undefined,
    ext: typeof flags.ext === "string" ? flags.ext : undefined,
    unused: flags.unused === true,
    hashes,
  };
}

function line(a: StoreAsset): string {
  const use = a.branches.length ? a.branches.map((b) => `${b.branch}:${b.path}`).join(", ") : "unused";
  return `${a.hash.slice(7, 19)}  ${size(a.size).padStart(9)}  ${a.name}  (${use})`;
}

export async function cmdAssets(a: AssetsArgs): Promise<number> {
  const [verb, ...hashes] = a.words;
  if (verb && !["get", "cleanup"].includes(verb)) die(USAGE);
  const all = await api("GET", `/api/projects/${a.project}/assets`, z.array(StoreAsset));
  const picked = pickAssets(all, queryOf(a.flags, verb ? hashes : []));
  if (verb === "get") return getAssets(picked, a.flags.out);
  if (verb === "cleanup") return cleanupAssets(a.project, picked, a.flags["dry-run"] === true);
  if (a.flags.json === true) console.log(JSON.stringify(picked, null, 2));
  else {
    for (const x of picked) console.log(line(x));
    console.log(`${picked.length} files, ${size(picked.reduce((n, x) => n + x.size, 0))}`);
  }
  return 0;
}

/** Write each file into the directory under its name. A second file with the same name gets the start of its hash. */
async function getAssets(picked: StoreAsset[], out: unknown): Promise<number> {
  if (typeof out !== "string") die("cograph assets get needs --out <dir>");
  if (!picked.length) die("no file matches");
  for (const x of picked) {
    let file = join(out, x.name);
    if (existsSync(file)) file = join(out, `${x.hash.slice(7, 15)}-${x.name}`);
    await download(`/api/assets/${encodeURIComponent(x.hash)}`, file);
    console.log(`wrote ${file}`);
  }
  console.log(`${picked.length} files in ${out}. To give them to a person, put them in one zip and deliver it with \`cograph artifact\`.`);
  return 0;
}

/** Remove the picked files that nothing uses. The server keeps a file that main or a live branch uses. */
async function cleanupAssets(project: string, picked: StoreAsset[], dryRun: boolean): Promise<number> {
  const unused = picked.filter((x) => x.branches.length === 0);
  const used = picked.length - unused.length;
  if (used) console.log(`${used} of the files are in use, and cleanup keeps them`);
  const freed = size(unused.reduce((n, x) => n + x.size, 0));
  if (dryRun) {
    for (const x of unused) console.log(line(x));
    console.log(`cleanup would remove ${unused.length} files and free ${freed}`);
    return 0;
  }
  if (!unused.length) { console.log("no unused file matches"); return 0; }
  const r = await api("POST", `/api/projects/${project}/cleanup`, z.object({ removed: z.array(z.string()) }), { hashes: unused.map((x) => x.hash) });
  console.log(`removed ${r.removed.length} files and freed about ${freed}`);
  return 0;
}

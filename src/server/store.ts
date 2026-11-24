/**
 * The project asset store: one copy of each binary asset, by its SHA-256.
 *
 * The store is a cache of what the users supplied, not version control.
 * cograph never removes an asset by itself; a person does, with cleanup.
 */
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, createReadStream, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AssetManifest } from "../format/types.js";
import { canonicalJson } from "../format/canonical.js";

export class AssetStore {
  constructor(readonly dir: string) {
    mkdirSync(dir, { recursive: true });
  }

  pathOf(hash: string): string {
    const hex = hash.replace(/^sha256:/, "");
    if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error(`not a sha256 hash: ${hash}`);
    return join(this.dir, hex.slice(0, 2), hex);
  }

  has(hash: string): boolean {
    try { return existsSync(this.pathOf(hash)); } catch { return false; }
  }

  /** Put bytes in the store. Returns the hash. */
  putBytes(bytes: Uint8Array): { hash: string; size: number } {
    const hex = createHash("sha256").update(bytes).digest("hex");
    const hash = `sha256:${hex}`;
    const p = this.pathOf(hash);
    if (!existsSync(p)) {
      mkdirSync(dirname(p), { recursive: true });
      const tmp = `${p}.tmp${process.pid}`;
      writeFileSync(tmp, bytes);
      chmodSync(tmp, 0o444);
      renameSync(tmp, p);
    }
    return { hash, size: bytes.length };
  }

  /** Put a file in the store. Returns the hash. */
  async putFile(file: string): Promise<{ hash: string; size: number }> {
    const hex = await hashFile(file);
    const hash = `sha256:${hex}`;
    const p = this.pathOf(hash);
    if (!existsSync(p)) {
      mkdirSync(dirname(p), { recursive: true });
      const tmp = `${p}.tmp${process.pid}`;
      copyFileSync(file, tmp);
      chmodSync(tmp, 0o444);
      renameSync(tmp, p);
    }
    return { hash, size: statSync(p).size };
  }

  remove(hash: string): void {
    const p = this.pathOf(hash);
    if (existsSync(p)) rmSync(p, { force: true });
  }

  sizeOf(hash: string): number {
    return statSync(this.pathOf(hash)).size;
  }
}

export function hashFile(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash("sha256");
    createReadStream(file).on("data", (d) => h.update(d)).on("error", reject).on("end", () => resolve(h.digest("hex")));
  });
}

export function hashText(s: string | Uint8Array): string {
  return "sha256:" + createHash("sha256").update(s).digest("hex");
}

export function readManifest(root: string): AssetManifest {
  const p = join(root, "assets.json");
  if (!existsSync(p)) return { assets: {} };
  try {
    const m = JSON.parse(readFileSync(p, "utf8"));
    return m && m.assets ? m : { assets: {} };
  } catch {
    return { assets: {} };
  }
}

export function writeManifest(root: string, m: AssetManifest): void {
  const sorted: AssetManifest = { assets: Object.fromEntries(Object.entries(m.assets).sort(([a], [b]) => (a < b ? -1 : 1))) };
  writeFileSync(join(root, "assets.json"), canonicalJson(sorted));
}

/**
 * Put the files of the manifest into a worktree. A reference file is a
 * read-only link into the store. A working file is a copy, so a tool can save
 * it. A file that is already correct stays as it is.
 */
export function materialize(root: string, store: AssetStore): { linked: string[]; copied: string[]; missing: string[] } {
  const m = readManifest(root);
  const out = { linked: [] as string[], copied: [] as string[], missing: [] as string[] };
  for (const [path, entry] of Object.entries(m.assets)) {
    if (path.includes("..") || path.startsWith("/")) continue;
    const dest = join(root, path);
    if (!store.has(entry.hash)) { out.missing.push(path); continue; }
    const src = store.pathOf(entry.hash);
    mkdirSync(dirname(dest), { recursive: true });
    let st: ReturnType<typeof lstatSync> | null = null;
    try { st = lstatSync(dest); } catch { st = null; }
    if (entry.kind === "reference") {
      if (st?.isSymbolicLink()) {
        try { if (statSync(dest).ino === statSync(src).ino) continue; } catch { /* a broken link */ }
      }
      if (st) unlinkSync(dest);
      symlinkSync(src, dest);
      out.linked.push(path);
    } else {
      if (st && !st.isSymbolicLink()) continue; // the working copy may hold unsaved work
      if (st) unlinkSync(dest);
      copyFileSync(src, dest);
      chmodSync(dest, 0o644);
      out.copied.push(path);
    }
  }
  return out;
}

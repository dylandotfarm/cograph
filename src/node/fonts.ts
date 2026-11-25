/**
 * The system fonts of this machine, by family.
 *
 * The renderer draws with each font in the font folders of the system. The
 * browser preview cannot reach those files, so the server serves them: then
 * the preview draws the same faces as the render on this machine.
 */
import { closeSync, existsSync, openSync, readSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fontInfo } from "../format/fontname.js";

export interface SystemFace {
  path: string;
  weight: number;
  italic: boolean;
}

/** The font folders of Linux, macOS and Windows. */
export function systemFontDirs(): string[] {
  const home = process.env.HOME ?? "";
  return ["/usr/share/fonts", "/usr/local/share/fonts", join(home, ".fonts"), join(home, ".local/share/fonts"),
    "/System/Library/Fonts", "/Library/Fonts", join(home, "Library/Fonts"), "C:\\Windows\\Fonts"].filter((d) => existsSync(d));
}

/**
 * Read the font information of a file without the whole file: the table
 * directory, then only the `name` and `OS/2` tables, put together into a
 * small font that fontInfo can read.
 */
function readFace(path: string): ReturnType<typeof fontInfo> | null {
  let fd = -1;
  try {
    fd = openSync(path, "r");
    const read = (off: number, len: number) => { const b = Buffer.alloc(len); readSync(fd, b, 0, len, off); return b; };
    const head = read(0, 12);
    const n = head.readUInt16BE(4);
    if (n > 200) return null;
    const dir = read(12, n * 16);
    const parts: Buffer[] = [];
    let at = 12 + n * 16;
    for (let i = 0; i < n; i++) {
      const tag = dir.readUInt32BE(i * 16);
      if (tag !== 0x6e616d65 && tag !== 0x4f532f32) continue;
      const len = Math.min(dir.readUInt32BE(i * 16 + 12), 1 << 20);
      parts.push(read(dir.readUInt32BE(i * 16 + 8), len));
      dir.writeUInt32BE(at, i * 16 + 8);
      at += len;
    }
    return fontInfo(Buffer.concat([head, dir, ...parts]));
  } catch {
    return null;
  } finally {
    if (fd >= 0) closeSync(fd);
  }
}

let index: Map<string, SystemFace[]> | null = null;
/** The name of each family as the font gives it, by the name in lower case. */
const familyNames = new Map<string, string>();

/** Each system font face, by its family in lower case. The server reads the folders once. */
export function systemFonts(): Map<string, SystemFace[]> {
  if (index) return index;
  index = new Map();
  const walk = (dir: string, depth: number) => {
    let names: string[] = [];
    try { names = readdirSync(dir); } catch { return; }
    for (const name of names) {
      const p = join(dir, name);
      let st;
      try { st = statSync(p); } catch { continue; }
      if (st.isDirectory()) { if (depth < 6) walk(p, depth + 1); continue; }
      if (!/\.(ttf|otf)$/i.test(name)) continue;
      const info = readFace(p);
      for (const family of info?.families ?? []) {
        const key = family.toLowerCase();
        if (!familyNames.has(key)) familyNames.set(key, family);
        if (!index!.has(key)) index!.set(key, []);
        // The same face in two folders (or through a link) is one face.
        const faces = index!.get(key)!;
        if (!faces.some((f) => f.weight === info!.weight && f.italic === info!.italic)) faces.push({ path: p, weight: info!.weight, italic: info!.italic });
      }
    }
  };
  for (const d of systemFontDirs()) walk(d, 0);
  return index;
}

/** The family names of the system fonts, sorted. */
export function systemFontFamilies(): string[] {
  return [...systemFonts().keys()].map((k) => familyNames.get(k) ?? k).sort((a, b) => a.localeCompare(b));
}

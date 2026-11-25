/**
 * The fonts of a project, in the browser.
 *
 * The server renders with each font file of the asset manifest, under two
 * names: the file name without its extension ("assets/fonts/DejaVuSans.ttf"
 * is "DejaVuSans"), and the family inside the file ("DejaVu Sans"). It also
 * renders with the system fonts of its machine. The browser loads the same
 * files under the same names, or the live preview, the board and the cards
 * draw text with another face than the render.
 */
import { get, mediaUrl } from "./api.js";
import { fontInfo } from "../format/fontname.js";
import type { Project } from "../format/types.js";

const loaded = new Map<string, Promise<string[]>>();
const system = new Map<string, Promise<boolean>>();
/** The families, in lower case, that a loaded face of this page has. */
const have = new Set<string>();

function familyOf(path: string): string {
  const base = path.split("/").pop() ?? path;
  return base.replace(/\.(ttf|otf|woff2?)$/i, "");
}

async function addFace(family: string, src: string | ArrayBuffer, desc?: FontFaceDescriptors): Promise<boolean> {
  try {
    document.fonts.add(await new FontFace(family, src, desc).load());
    have.add(family.toLowerCase());
    return true;
  } catch (e) {
    console.warn(`cograph: the font "${family}" did not load:`, e);
    return false;
  }
}

/** One font file of the project, under its file name and under the families inside it. */
async function loadFile(url: string, path: string): Promise<string[]> {
  const bytes = await (await fetch(url)).arrayBuffer();
  const info = fontInfo(new Uint8Array(bytes));
  const names = [familyOf(path)];
  await addFace(names[0], bytes);
  for (const f of info.families) {
    if (await addFace(f, bytes, { weight: String(info.weight), style: info.italic ? "italic" : "normal" })) names.push(f);
  }
  return names;
}

/** The system fonts of the server for one family, as the renderer draws with them. */
function loadSystem(family: string): Promise<boolean> {
  const key = family.toLowerCase();
  let job = system.get(key);
  if (!job) {
    job = get(`/api/fonts?family=${encodeURIComponent(family)}`).then(async (faces: { i: number; weight: number; italic: boolean }[]) => {
      const ok = await Promise.all(faces.map((f) => addFace(family,
        `url("${mediaUrl(`/api/fonts/file?family=${encodeURIComponent(family)}&i=${f.i}`)}")`,
        { weight: String(f.weight), style: f.italic ? "italic" : "normal" })));
      return ok.some(Boolean);
    }).catch(() => false);
    system.set(key, job);
  }
  return job;
}

/** The families that the text layers of a project name. */
function usedFamilies(project: Project): string[] {
  const out = new Set<string>();
  for (const shot of Object.values(project.shots)) for (const l of Object.values(shot.layerMap)) if (l.type === "text") out.add(l.props.font ?? "DejaVu Sans");
  return [...out];
}

/**
 * Load each font file of the project, then the system fonts of the server for
 * each family that the project does not hold. The promise ends when all are
 * ready (or failed).
 */
export async function loadProjectFonts(project: Project | null, projectId: string, threadId: string | null): Promise<void> {
  if (!project) return;
  const jobs: Promise<unknown>[] = [];
  for (const [path, entry] of Object.entries(project.assets.assets)) {
    if (!/\.(ttf|otf|woff2?)$/i.test(path)) continue;
    let job = loaded.get(entry.hash);
    if (!job) {
      job = loadFile(mediaUrl(`/api/projects/${projectId}/asset?path=${encodeURIComponent(path)}${threadId ? `&thread=${threadId}` : ""}`), path).catch(() => []);
      loaded.set(entry.hash, job);
    }
    jobs.push(job);
  }
  await Promise.all(jobs);
  await Promise.all(usedFamilies(project).filter((f) => !have.has(f.toLowerCase())).map(loadSystem));
}

/**
 * The families that text layers name and that neither the project nor the
 * server has. The render draws them with a fallback face too. Call it after
 * loadProjectFonts.
 */
export function missingFonts(project: Project): string[] {
  return usedFamilies(project).filter((f) => !have.has(f.toLowerCase()));
}

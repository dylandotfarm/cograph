/**
 * The fonts of a project, in the browser.
 *
 * The server renders with each font file of the asset manifest, by the file
 * name without its extension ("assets/fonts/Inter.ttf" is "Inter"). The
 * browser must load the same files under the same names, or the live preview,
 * the board and the cards draw text with another face than the render.
 */
import { mediaUrl } from "./api.js";
import type { Project } from "../format/types.js";

const loaded = new Map<string, Promise<void>>();

function familyOf(path: string): string {
  const base = path.split("/").pop() ?? path;
  return base.replace(/\.(ttf|otf|woff2?)$/i, "");
}

/** Load each font file of the project. The promise ends when all are ready (or failed). */
export function loadProjectFonts(project: Project | null, projectId: string, threadId: string | null): Promise<void> {
  if (!project) return Promise.resolve();
  const jobs: Promise<void>[] = [];
  for (const [path, entry] of Object.entries(project.assets.assets)) {
    if (!/\.(ttf|otf|woff2?)$/i.test(path)) continue;
    const key = `${entry.hash}|${familyOf(path)}`;
    let job = loaded.get(key);
    if (!job) {
      const url = mediaUrl(`/api/projects/${projectId}/asset?path=${encodeURIComponent(path)}${threadId ? `&thread=${threadId}` : ""}`);
      const face = new FontFace(familyOf(path), `url("${url}")`);
      job = face.load().then((f) => { document.fonts.add(f); }).catch((e) => console.warn(`cograph: the font ${path} did not load:`, e));
      loaded.set(key, job);
    }
    jobs.push(job);
  }
  return Promise.all(jobs).then(() => undefined);
}

/** The families of the fonts that text layers name, for a check in the browser. */
export function missingFonts(project: Project): string[] {
  const out = new Set<string>();
  const check = (font: string | undefined) => {
    const f = font ?? "DejaVu Sans";
    if (!document.fonts.check(`16px "${f}"`)) out.add(f);
  };
  for (const shot of Object.values(project.shots)) for (const l of Object.values(shot.layerMap)) if (l.type === "text") check(l.props.font);
  return [...out];
}

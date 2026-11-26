/** The text of a version in the version menu of the review head. */
import type { Render } from "../../api/types.js";

/** The version, the target and the time: `v2 shot:eel-bike · Nov 25, 05:50 PM`. */
export function versionLabel(r: Pick<Render, "draft" | "version" | "target" | "created">): string {
  const when = new Date(r.created).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  return `${r.draft ? "draft" : `v${r.version}`} ${r.target} · ${when}`;
}

/** Which card of a space holds a render. */
import type { Render, SpaceCard } from "../../api/types.js";

/**
 * The card that shows the render, or else the card of its target. A card
 * shows the newest render of its target, so an older version or a draft
 * opens in the card of its target.
 */
export function cardOfRender(items: SpaceCard[], render: Pick<Render, "id" | "target">): SpaceCard | null {
  return items.find((x) => x.render?.id === render.id || (x.kind === "render" && x.ref === render.id))
    ?? items.find((x) => x.render?.target === render.target)
    ?? null;
}

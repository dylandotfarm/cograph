/**
 * The view of one item of the timeline of a thread: a message, a tool call,
 * a render, a review, a change or an event.
 */
import { h, md } from "./dom.js";
import { mediaUrl } from "./api.js";
import { emitLocal } from "./state.js";
import { openRender } from "./main.js";
import type { Chip as SentChip, Item } from "../api/types.js";

export function time(iso: string) {
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** A drawover, a card or a file that went with a message: a small chip, not the JSON that the agent read. */
function chipView(c: SentChip): HTMLElement {
  if (c.kind === "drawover") {
    const url = mediaUrl(`/api/drawovers/${c.id}/image`);
    return h("a.msg-chip.drawover", { href: url, target: "_blank", title: "open the drawing" }, h("img.chip-thumb", { src: url, loading: "lazy" }), `[ ${c.label} ]`);
  }
  if (c.kind === "item") return h("span.msg-chip.item", { title: "open it in the space", onclick: () => emitLocal({ type: "focus-item", itemId: c.id }) }, `[ ${c.label} ]`);
  return h("span.msg-chip", null, `[ ${c.label} ]`);
}

export function itemView(it: Item): HTMLElement {
  switch (it.kind) {
    case "user": {
      const d = it.data;
      return h(`div.item.user${d.queued ? ".queued" : ""}`, null,
        h("div.who", null, h("span.name", null, it.author), d.authorKind === "agent" ? h("span.tag", null, "agent") : null, h("span.time", null, time(it.created)), d.queued ? h("span.tag", null, "queued") : null),
        d.text ? md(d.text) : null,
        (d.chips ?? []).length ? h("div.msg-chips", null, d.chips.map((c) => chipView(c)))
          : (d.images ?? []).length ? h("div.dim", null, `${d.images.length} image${d.images.length > 1 ? "s" : ""} attached`) : null);
    }
    case "assistant":
      return h("div.item.assistant", null, h("div.who", null, h("span.name", null, "agent"), h("span.time", null, time(it.created))), md(it.data.text ?? ""));
    case "tool": {
      const d = it.data;
      const out = h("pre.tool-out", { hidden: true }, d.output ?? "");
      return h(`div.item.tool.${d.status}`, { onclick: () => { out.hidden = !out.hidden; } },
        h("span.glyph", null, d.status === "running" ? "◐" : d.status === "error" ? "✕" : "·"),
        h("span.tname", null, d.name), " ", h("span.tsum", null, d.summary ?? ""), out);
    }
    case "render": {
      const d = it.data;
      const pct = Math.round((d.progress ?? 0) * 100);
      const bar = d.status === "rendering" ? h("span.bar", null, "█".repeat(Math.round(pct / 10)) + "░".repeat(10 - Math.round(pct / 10)), ` ${pct}%`) : null;
      return h(`div.item.render.${d.status}`, { onclick: () => openRender(d.renderId) },
        h("span.glyph", null, "▶"),
        h("b", null, d.draft ? "draft" : `v${d.version}`), ` ${d.target} · ${d.status}`, bar,
        d.checks ? h(`span.check.${d.checks}`, null, ` checks ${d.checks}`) : null,
        d.review && d.review !== "none" ? h("span.dim", null, ` · review ${d.review}`) : null,
        d.status === "done" ? h("img.thumb", { src: mediaUrl(`/api/renders/${d.renderId}/file/frames/00000.jpg`), loading: "lazy" }) : null,
        d.error ? h("div.err", null, d.error) : null);
    }
    case "review": {
      const d = it.data;
      return h(`div.item.review.${d.decision}`, { onclick: () => openRender(d.renderId) },
        h("div.who", null, h("span.name", null, "reviewer"), h("span.tag", null, "agent"), h("span.time", null, time(it.created))),
        h("div", null, h("b", null, d.decision === "approve" ? "✓ approves" : d.decision === "changes" ? "✎ asks for changes" : "? no clear verdict"), d.notes ? ` · ${d.notes} notes` : ""),
        md(d.summary ?? ""));
    }
    case "change": {
      const d = it.data;
      return h("div.item.change", null, h("span.glyph", null, "◆"), h("b", null, `${d.kind === "edit" ? "change" : d.kind} `), d.reason,
        h("span.dim", null, ` · ${(d.files ?? []).length} files${d.commit ? ` · ${String(d.commit).slice(0, 8)}` : ""}${(d.notes ?? []).length ? ` · answers ${d.notes.length} note${d.notes.length > 1 ? "s" : ""}` : ""}`));
    }
    case "result": {
      const d = it.data;
      return h(`div.item.result${d.ok ? "" : ".bad"}`, null, `── turn ${d.ok ? "done" : `ended: ${d.error ?? "error"}`}${d.durationMs ? ` in ${(d.durationMs / 1000).toFixed(0)} s` : ""}${d.costUsd ? ` · $${Number(d.costUsd).toFixed(2)}` : ""} ──`);
    }
    case "error":
      return h("div.item.error", null, "✕ ", it.data.text);
    default: {
      const d = it.data;
      const renderId = d.renderId;
      return h("div.item.event", { onclick: renderId ? () => openRender(renderId) : undefined }, h("span.glyph", null, "•"), " ", d.text ?? it.kind, h("span.time", null, time(it.created)));
    }
  }
}

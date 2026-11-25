/** The JPEG proxy frames of a render, loaded six at a time. */
import { mediaUrl } from "../api.js";
import type { Render } from "../../api/types.js";

export class Frames {
  private imgs: (HTMLImageElement | undefined)[] = [];
  private queue: number[] = [];
  private inflight = 0;
  constructor(readonly render: Render, readonly count: number, private onLoad: () => void) {}

  url(f: number) {
    return mediaUrl(`/api/renders/${this.render.id}/file/frames/${String(f).padStart(5, "0")}.jpg`);
  }

  get(f: number): HTMLImageElement | null {
    f = Math.max(0, Math.min(this.count - 1, f));
    let img = this.imgs[f];
    if (!img) {
      img = new Image();
      img.decoding = "async";
      this.imgs[f] = img;
      this.inflight++;
      img.onload = img.onerror = () => { this.inflight--; this.onLoad(); this.pump(); };
      img.src = this.url(f);
    }
    return img.complete && img.naturalWidth > 0 ? img : null;
  }

  /** The nearest loaded frame at or before f, while f loads. */
  nearest(f: number): HTMLImageElement | null {
    for (let i = f; i >= 0 && i > f - 30; i--) {
      const img = this.imgs[i];
      if (img?.complete && img.naturalWidth > 0) return img;
    }
    return null;
  }

  prefetch(from: number, n: number) {
    this.queue = [];
    for (let i = 0; i < n; i++) this.queue.push((from + i) % this.count);
    for (let i = 0; i < this.count; i += 1) this.queue.push(i);
    this.pump();
  }

  private pump() {
    while (this.inflight < 6 && this.queue.length) {
      const f = this.queue.shift()!;
      if (!this.imgs[f]) this.get(f);
    }
  }
}

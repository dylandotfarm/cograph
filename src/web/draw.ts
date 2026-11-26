/**
 * The drawing tools, the same in each view that takes a drawing: the player,
 * an image, a contact sheet and a board frame.
 *
 * Keys: s pen, h highlight, a arrow, r rectangle, d oval, t text, e eraser
 * (it removes one shape), z undo. Tap a tool key to turn the tool on or off.
 * Hold a tool key to use the tool until the key comes up (see spring.ts).
 */
import { h, clear } from "./dom.js";
import { hitShape, type Shape } from "../format/annotate.js";
import { SpringKeys } from "./spring.js";
import { toolIcon } from "./toolicons.js";

export type Tool = "none" | "pen" | "highlight" | "arrow" | "box" | "ellipse" | "text" | "eraser";

export const TOOL_KEYS: Record<string, Tool> = { s: "pen", h: "highlight", a: "arrow", r: "box", d: "ellipse", t: "text", e: "eraser" };

const TOOLS: { id: Exclude<Tool, "none">; label: string; key: string }[] = [
  { id: "pen", label: "pen", key: "s" },
  { id: "highlight", label: "highlight", key: "h" },
  { id: "arrow", label: "arrow", key: "a" },
  { id: "box", label: "rect", key: "r" },
  { id: "ellipse", label: "oval", key: "d" },
  { id: "text", label: "text", key: "t" },
  { id: "eraser", label: "eraser", key: "e" },
];

export const COLORS = ["#f15060", "#ffe800", "#82d8d5", "#ff48b0", "#ece6da"];

export class Drawing {
  tool: Tool;
  color = COLORS[0];
  draft: Shape[] = [];
  current: Shape | null = null;
  readonly bar = h("span.draw-tools");
  /** The tool key that is down, when there is one. */
  private springs = new SpringKeys(() => this.tool, (t) => this.use(t));
  /** Removes the listeners of the hold. */
  private unlisten = () => {};

  /** `onChange` redraws; `onTool` tells the view that the tool changed. */
  constructor(private onChange: () => void, initial: Tool = "none", private onTool: (t: Tool) => void = () => {}) {
    this.tool = initial;
    this.paint();
  }

  shapes(): Shape[] {
    return this.current ? [...this.draft, this.current] : this.draft;
  }

  get active(): boolean {
    return this.tool !== "none";
  }

  /** Turns the tool on, or off when it is on already. This ends a hold and keeps the result. */
  setTool(t: Tool) {
    this.springs.drop();
    this.use(this.tool === t ? "none" : t);
  }

  private use(t: Tool) {
    if (t === this.tool) return;
    this.tool = t;
    this.onTool(t);
    this.paint();
  }

  clear() {
    this.draft = [];
    this.current = null;
    this.changed();
  }

  undo() {
    this.draft.pop();
    this.changed();
  }

  private changed() {
    this.onChange();
    this.paint();
  }

  /** A pointer goes down at p (0 to 1 of the picture). Returns false when no tool is on. */
  down(p: [number, number]): boolean {
    const w = 0.004;
    if (this.tool !== "none") this.springs.used();
    switch (this.tool) {
      case "none": return false;
      case "eraser": this.erase(p); return true;
      case "text": {
        // The prompt takes the keyup, so a hold that opens the prompt ends here.
        this.springs.end(performance.now());
        const text = prompt("Text:");
        if (text?.trim()) { this.draft.push({ type: "text", x: p[0], y: p[1], text: text.trim(), color: this.color, size: 0.04 }); this.changed(); }
        return true;
      }
      case "pen": this.current = { type: "pen", points: [p], color: this.color, width: w }; break;
      case "highlight": this.current = { type: "highlight", points: [p], color: this.color === "#ece6da" ? "#ffe800" : this.color, width: 0.03 }; break;
      case "arrow": this.current = { type: "arrow", from: p, to: p, color: this.color, width: w }; break;
      case "box": case "ellipse": this.current = { type: this.tool, x: p[0], y: p[1], w: 0, h: 0, color: this.color, width: w }; break;
    }
    this.onChange();
    return true;
  }

  move(p: [number, number], pressed: boolean) {
    if (this.tool === "eraser" && pressed) { this.erase(p); return; }
    const c = this.current;
    if (!c) return;
    if (c.type === "pen" || c.type === "highlight") c.points.push(p);
    else if (c.type === "arrow") c.to = p;
    else if (c.type === "box" || c.type === "ellipse") { c.w = p[0] - c.x; c.h = p[1] - c.y; }
    this.onChange();
  }

  up() {
    const c = this.current;
    if (!c) return;
    if (c.type === "box" || c.type === "ellipse") {
      if (c.w < 0) { c.x += c.w; c.w = -c.w; }
      if (c.h < 0) { c.y += c.h; c.h = -c.h; }
    }
    this.draft.push(c);
    this.current = null;
    this.changed();
  }

  private erase(p: [number, number]) {
    const i = hitShape(this.draft, p);
    if (i >= 0) { this.draft.splice(i, 1); this.changed(); }
  }

  /** The drawing keys. Returns true when it used the key. */
  key(e: KeyboardEvent): boolean {
    if (e.altKey || e.ctrlKey || e.metaKey) return false;
    const t = TOOL_KEYS[e.key];
    if (t) { if (!e.repeat) this.hold(t, e.key); return true; }
    if (e.key === "z" && this.draft.length) { this.undo(); return true; }
    if (e.key === "Escape" && this.tool !== "none") { this.setTool(this.tool); return true; }
    return false;
  }

  /** A tool key goes down: the tool is on until the key comes up, and then a tap keeps it and a hold does not. */
  private hold(t: Tool, key: string) {
    this.springs.down(t, key, performance.now());
    this.unlisten();
    const up = (e: KeyboardEvent) => { this.springs.up(e.key, performance.now()); if (!this.springs.held) this.unlisten(); };
    const blur = () => { this.springs.end(performance.now()); this.unlisten(); };
    document.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    this.unlisten = () => {
      document.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
      this.unlisten = () => {};
    };
  }

  paint() {
    clear(this.bar,
      TOOLS.map((t) => h(`button.small.tool${this.tool === t.id ? ".on" : ""}`, { title: `${t.label} (${t.key}, hold to use once)`, "aria-label": t.label, onclick: () => this.setTool(t.id) }, toolIcon(t.id))),
      h("span.swatches", null, COLORS.map((c) => h(`button.swatch${this.color === c ? ".on" : ""}`, { style: { background: c }, onclick: () => { this.color = c; this.paint(); } }))),
      h("button.small", { title: "undo (z)", onclick: () => this.undo(), disabled: !this.draft.length }, "undo"),
      h("button.small", { onclick: () => this.clear(), disabled: !this.draft.length }, "clear"));
  }
}

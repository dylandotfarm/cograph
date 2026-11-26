/** The icons of the drawing tools: SVG paths on a 16 by 16 grid, drawn with the text color. */
import type { Tool } from "./draw.js";

const PATHS: Record<Exclude<Tool, "none">, string> = {
  pen: '<path d="M3 13l.8-3.2L10.5 3.1l2.4 2.4-6.7 6.7z"/><path d="M9.3 4.3l2.4 2.4"/>',
  highlight: '<path d="M5 10.5l5.5-6.5 2.5 2.5-6.5 5.5z"/><path d="M5 10.5l-1.5 2h2.5l1-1"/><path d="M2 14.5h12" stroke-width="2.4" opacity=".6"/>',
  arrow: '<path d="M3 13L13 3"/><path d="M7 3h6v6"/>',
  box: '<rect x="2.5" y="4" width="11" height="8" rx=".5"/>',
  ellipse: '<ellipse cx="8" cy="8" rx="6" ry="4.5"/>',
  text: '<path d="M3 3.5h10M8 3.5v9.5M6 13h4"/>',
  eraser: '<path d="M6 13.5L2.5 10l6.5-6.5 4.5 4.5-5.5 5.5z"/><path d="M5 7.5l4.5 4.5M6 13.5h8"/>',
};

/** An SVG element for the tool. */
export function toolIcon(t: Exclude<Tool, "none">): SVGSVGElement {
  const tpl = document.createElement("template");
  tpl.innerHTML = `<svg class="tool-icon" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PATHS[t]}</svg>`;
  // The template holds one svg element, from the string above.
  return tpl.content.firstElementChild as SVGSVGElement;
}

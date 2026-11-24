# Research: the colors of cograph

*Date of research: 2026-11-24. Status: the brand and the web UI use Riso Proof (see [Decision](#decision)).*

This report answers three questions:

1. Do the colors of cograph look like the colors of Claude, or like the colors of an average AI-made project?
2. Which color areas do AI companies, AI-made apps and motion-graphics tools already use?
3. Which color areas are open, and which of them fit a tool for motion graphics?

The decision and the recommendation are at the start. The evidence follows.

## Decision

On 2026-11-24, the user chose **Riso Proof** (direction 3 below) for the brand: the logo, the hero GIF and the splash. The research put Bars & Scope first, but the user chose riso after a review of about 30 options on the logo. The reasons:

- Riso Proof is the warmest direction, and it has the feel of a design studio.
- No AI brand and no motion tool that we found uses the risograph inks.
- The fluorescent pink and the yellow work as the two keys of the new hand-off mark (see [logo.md](logo.md)).

The brand colors are ground `#14121A`, paper `#ECE6DA`, pink `#FF48B0`, yellow `#FFE800`, mint `#82D8D5` and track `#4A4558`. The wordmark uses DejaVu Sans Bold, and the tagline uses DejaVu Sans Mono.

The hero GIF in the README and the web UI now use Riso Proof. The UI maps the inks to these roles:

| Role | Value |
| --- | --- |
| Accent, and a thread that works | pink `#FF48B0` |
| Success | mint `#82D8D5` |
| Warning, and code | yellow `#FFE800` |
| Danger | riso bright red `#F15060` |
| Information | riso cornflower `#62A8E5` |
| Background, and the faint lines | ground `#14121A`, track `#4A4558` |
| Text | paper `#ECE6DA` |

The drawing colors in `src/web/` are bright red, yellow, mint, pink and paper. The server, the node renderer and the demo templates in [Other places with hard-coded colors](#other-places-with-hard-coded-colors) still use the old colors. A later change will move them.

## Recommendation (from the research, before the decision)

- **Change the brand colors.** The old logo and the old hero GIF used coral and rust on a warm brown-black. That is the area of Claude.
- **Change the UI accent and the status colors.** They are Tailwind defaults, and they are the most common signal of an AI-made app.
- **Keep the TUI look.** The monospace cells and the box-drawing borders are the part of cograph that is already distinct.
- **Use the colors of video engineering.** The first choice is "Bars & Scope": the SMPTE color bars and the PLUGE black levels. No software brand uses them, and a motion-graphics artist knows them. The user chose Riso Proof instead (see [Decision](#decision)).
- **Keep the drawing colors separate from the brand.** A drawn note must show on all footage, so the drawing colors must be saturated. Move them off the exact Tailwind values.

## The colors that cograph used before the decision

### The brand: logo, hero GIF, splash

These values come from samples of the frames of the old hero GIF. The hero GIF now uses Riso Proof.

| Role | cograph | Claude |
| --- | --- | --- |
| Mark | `#e88050`, `#d05038`, `#882818` | `#D97757` (clay) |
| Background | about `#120a08` (warm brown-black) | `#141413` |
| Text | about `#f8f0e8` (warm off-white) | `#FAF9F5` (ivory) |

The hue, the saturation and the warm black are almost the same as those of Claude. Some guides against "AI slop" now name terracotta on cream or on a warm black as "the Claude look" ([avoid-ai-design](https://github.com/funboy322/avoid-ai-design), [Medium](https://medium.com/@anup.karanjkar08/the-anti-slop-look-is-now-ai-slop-11-claude-design-secrets-nobody-tells-you-0c11c2bb2359)).

The demo template in `templates/demo/shots/logo/` uses a different set: `#7c87ff`, `#5865f2` and `#2a3f95`. That set has the problem of the UI (see below).

### The UI: `web/style.css`

| Value | What it is | Signal of an AI-made app |
| --- | --- | --- |
| `#10b981` | Tailwind emerald-500, exact | High |
| `#3b82f6` | Tailwind blue-500, exact | High |
| `#f59e0b` | Tailwind amber-500, exact | High |
| `#ef4444` | Tailwind red-500, exact | High |
| `#7c87ff` | Not a Tailwind value, but the hue is that of indigo-400 (`#818cf8`) | High |
| `#7dd3fc` | Tailwind sky-300, exact | Medium |
| `#f5f5f5`, `#a3a3a3`, `#737373` | Tailwind neutral-100, neutral-400, neutral-500, exact | Medium |
| `#121212` | The dark surface of Material Design | Low |
| `#e5c07b` | The yellow of the One Dark editor theme | Low |
| `#3a3220`, `#f5f0e0` | The warm text cards | Low. The cream is near the cream of Claude. |

The set of four status colors at the 500 shade is the strongest signal. An LLM writes that set almost every time it makes a UI. The indigo accent is the signal that critics name most often. The creator of Tailwind said in 2025 that he will "formally apologize for making every button in Tailwind UI bg-indigo-500" ([dev.to](https://dev.to/alanwest/why-every-ai-built-website-looks-the-same-blame-tailwinds-indigo-500-3h2p)).

### Other places with hard-coded colors

A change to the palette must also change these files:

- The drawing colors: `src/web/draw.ts`, `src/web/review.ts` and `src/web/board.ts`. Each file has its own copy of the same five colors.
- The colors for the status of a note: `src/web/review.ts`, `src/web/board.ts` and `src/server/review.ts`.
- The fills of the canvas: `src/web/space.ts`, `src/web/preview.ts`, `src/web/image.ts`, `src/node/renderer.ts` and `src/server/review.ts`.
- The demo templates: `templates/demo/shots/` and `templates/demo/boards/main/frames/f1.json`.

## The tells of an AI-made app

The sources agree on this list. The first items are the strongest signals.

1. An indigo or violet accent, and gradients from purple to blue ([booplex](https://booplex.com/blog/why-ai-websites-look-the-same), [aihola](https://aihola.com/article/vibe-coding-purple-landing-pages)).
2. Text with a gradient fill ([mowgli.ai](https://mowgli.ai/blog/why-ai-built-apps-look-the-same)).
3. Inter, Geist or the system font as the only font. Anthropic's own frontend-design skill tells Claude not to use Inter and "purple gradients on white" ([wmedia.es](https://wmedia.es/en/tips/claude-code-frontend-design-skill)).
4. Emoji as icons, and a sparkle icon for each AI feature ([Hacker News](https://news.ycombinator.com/item?id=45871787)).
5. Three equal cards with large round corners, a gray border and an icon in a tinted circle ([Fountain Institute](https://www.thefountaininstitute.com/blog/signs-vibe-coded-ui)).
6. The default look of shadcn/ui: zinc or slate grays and a near-black primary color ([freedesignmd](https://freedesignmd.com/blog/shadcn-looks-generic)).
7. Glass panels with blur, and blurred spots of color behind them.
8. Status pills in emerald, amber and red at the 500 shade ([avoid-ai-design](https://github.com/funboy322/avoid-ai-design)).
9. A dark mode that nobody asked for, with gray text of low contrast.
10. The "tasteful" defaults, which are now tells too: cream with a serif face and terracotta (the Claude look), near-black with acid green, and the fonts Space Grotesk, Instrument Serif and Fraunces.

## The colors of AI companies and of creative tools

Most values come from third-party sites and from the websites of the brands, not from official brand guides.

| Color area | Brands | Status |
| --- | --- | --- |
| Orange: clay, coral and safety orange | Claude `#D97757`, Cohere `#FF7759`, Cursor `#F54E00`, Replit `#F26207`, Mistral `#FA520F`, Raycast `#FF6363`, Rive `#FF5B37`, Blender `#E87D0D`, Houdini `#FF6600`, Figma `#F24E1E` | The most crowded |
| Black and white | OpenAI, xAI, Vercel, Midjourney, Runway, Unreal, TouchDesigner | Crowded, with no character |
| Indigo, violet, blue to purple | Gemini, Linear `#5E6AD2`, Stability, Copilot, After Effects `#9999FF`, Cavalry, Jitter, Frame.io `#5B53FF` | Crowded, and the AI default |
| Saturated blue | Zed `#1348DC`, Spline `#0062FF`, Bolt `#2DA6FF` | Medium |
| Yellow | Hugging Face `#FFD21E` | Thin |
| Teal | Perplexity `#20808D`, Windsurf `#34E8BB` | Thin |
| Lime and chartreuse | Warp. Acid green on black is also a "tasteful AI" tell. | Thin, but a trap |
| Cyan on black, deep red, magenta as the primary color, ochre and olive, bottle green | None | Open |

Tools for motion graphics use orange or purple. AI labs use black and white, or gradients. Now, cograph has orange for the brand and indigo for the UI: the two most crowded areas.

Sources: [uicolours: Anthropic](https://uicolours.com/brands/anthropic), [loftlyy: Cursor](https://www.loftlyy.com/en/cursor), [brandcolorcode: Replit](https://www.brandcolorcode.com/replit), [designpieces: Mistral](https://www.designpieces.com/palette/mistral-color-palette-hex-and-rgb/), [getdesign: Cohere](https://getdesign.md/cohere/design-md), [uicolours: Linear](https://uicolours.com/brands/linear), [Adobe Design: Frame.io](https://adobe.design/ideas/rebranding-frameio), [zed.dev/brand](https://zed.dev/brand), [supabase.com/brand](https://supabase.com/brand), [brandpalettes: Blender](https://brandpalettes.com/blender-logo-colors/), [SideFX logo guide](https://media.sidefx.com/uploads/company/press/logos/sidefx_logo_usage_guidelines_may2024.pdf), [uicolours: Hugging Face](https://uicolours.com/brands/hugging-face), [designpieces: Perplexity](https://www.designpieces.com/palette/perplexity-color-palette-hex-and-rgb/).

## Three directions that fit motion graphics

The contrast values are WCAG ratios against the background of each direction.

### 1. Bars & Scope (first choice of the research)

These colors come from the SMPTE color bars at 75% and from the PLUGE black levels ([Wikipedia: SMPTE color bars](https://en.wikipedia.org/wiki/SMPTE_color_bars)).

| Role | Value | Contrast |
| --- | --- | --- |
| Background | `#0B0B0B` | |
| Surface | `#131313` | |
| Border | `#232323` | |
| Text | `#B4B4B4` (75% white) | 9.5:1 |
| Accent | `#10B4B4` (cyan) | 7.7:1 |
| Second color | `#B4B416` (yellow) | 8.9:1 |
| Fills for a selection | `#104E6A` (−I), `#481076` (+Q) | for fills only |

- This is the color language of video engineering, and the values are a standard.
- No software brand uses it.
- The magenta (3.4:1) and the red (2.8:1) of the bars are too dark for text. Make them brighter for text.
- Do not draw the test card. Use only the colors.

### 2. P7 Afterglow

The P7 phosphor of radar screens flashes blue-violet and then glows yellow-green for a long time ([xybre](https://publish.obsidian.md/xybre/permalink/e397c38e-aa6f-45eb-831f-f02a3836abc4)). The values are a background of `#05070D`, an accent of `#8FA0FF` and a glow of `#6AEF08`.

- The color can have a function: old frames and closed notes go from blue to green, as a trace on a radar screen does.
- The blue is near the indigo that cograph must leave, and the green is near the acid green of the "tasteful AI" look.

### 3. Riso Proof (the choice of the user)

These colors come from risograph inks: Fluorescent Pink `#FF48B0`, Mint `#82D8D5` and Yellow `#FFE800` on `#14121A` ([stencil.wiki](https://stencil.wiki/wiki/Category:Riso_inks)). The hex values of riso inks are only near values ([BYU Print Lab](https://printlab.byu.edu/riso)).

- It is the warmest direction, and it has the feel of a design studio.
- It is less near to video work than the other two directions.

### Other directions

- **Process CMYK and registration marks.** Cyan `#00AEEF`, magenta `#EC008C` and yellow `#FFF200` ([colorcode.tools](https://colorcode.tools/pantone/pantone-cyan)). A registration mark can be the playhead or the pin of a note. People link magenta with T-Mobile.
- **Cyanotype and blueprint.** Prussian blue `#081828` with Light Print `#90C0E8`. The dark blue is near the look of many tech brands.
- **Chroma key.** Key green `#00B140` and key blue `#0047BB` ([Clipchamp](https://clipchamp.com/en/blog/chroma-key/)). Use them only for views of alpha and of mattes.
- **P3 amber.** About `#FFB000`. It is too near the orange of Claude and to Tailwind amber.

## Accessibility

- Show the status of a note with a symbol and a word, not only with a color. For example: `○ open`, `◐ sent`, `● addressed`.
- Do not show a status only with red and green. A tally light uses red for "live" and green for "preview". Copy that meaning only with a symbol and a word.

# Research: the logo mark of cograph

*Date of research: 2026-11-24. Status: the user chose the hand-off mark (see [Decision](#decision)).*

This report answers two questions:

1. Is the old mark of cograph, three stacked tiles, an original mark?
2. Which marks are open for a tool for motion graphics, agents and the review of frames?

The colors are in [color.md](color.md).

## Decision

On 2026-11-24, the user chose the **hand-off mark**. The mark is a keyframe track with two keys:

1. A pink diamond: the key that a person sets.
2. A yellow sparkle with four points: the key that the agent makes next.

The mark shows the main idea of cograph: a person starts, and an agent continues.

### Why the mark keeps the sparkle

The research below tells the reader not to use the sparkle, because the sparkle alone is the most common AI trope. The hand-off mark uses the sparkle on purpose, in a different function:

- The sparkle is not the mark. It is one key on a keyframe track, next to the diamond of a person.
- In the mark, the sparkle has one clear meaning: "the agent made this key". The UI can use the same glyph for the keys and the edits of an agent.
- The diamond and the track come from the vocabulary of motion tools, and no software brand that we found uses them.

### Open risk

The sparkle is still a common AI glyph. At small sizes, the track is thin, and the mark can look like a diamond and a sparkle only. Check the mark at 16 px and at 32 px before a public release. If the sparkle reads as a generic AI symbol, change its shape and keep its place on the track.

## Recommendation (from the research, before the decision)

- **Replace the three stacked tiles.** The old mark is almost the same as the "layers" icon of Lucide and Feather, and as the logo of Buffer.
- **Use a mark from the vocabulary of motion tools.** The keyframe glyph, the bezier handle and the graph editor are the strongest sources. No software brand that we found uses them.
- **Do not use the AI tropes.** These are the sparkle, the asterisk, the knot with a hole in the center, the gradient orb, the swirl and the brain. The hand-off mark uses a sparkle as one key on a track. [Why the mark keeps the sparkle](#why-the-mark-keeps-the-sparkle) gives the reason.

This is not a trademark search. Do a search of the USPTO and EUIPO image records before the final decision.

## The old mark

The old mark has three squares. Each square turns 45° and has half its height. The squares stack with an overlap.

| Mark | How near | Source |
| --- | --- | --- |
| Lucide and Feather `layers` | Almost the same. The icon is a rhombus at 2:1 with two chevrons of the same shape below it. The icon is in shadcn/ui, so it is in thousands of apps. | [lucide.dev](https://lucide.dev/icons/layers) |
| Buffer | Very near. Three stacked layers, used as the logo for more than ten years. | [1000logos](https://1000logos.net/buffer-logo/) |
| Font Awesome `layer-group` | Very near. Not checked against the source. | fontawesome.com |
| Material Symbols `layers` and `stacks`, the layers button of Google Maps | Near. | [composables.com](https://composables.com/icons/icon-libraries/material-symbols/stacks) |
| Stock "layer logo" templates | Thousands of near copies. | [Vecteezy](https://www.vecteezy.com/free-vector/layer-logo) |

A user will see the old mark as the button for layers, not as a brand.

## The tropes of AI logos

| Trope | Examples | How common |
| --- | --- | --- |
| A sparkle with four points | Gemini, and the "AI" button in most products | The most common. The Nielsen Norman Group (NN/g) calls the icon unclear. |
| An asterisk or a starburst | Claude, Perplexity | High |
| A knot or a flower with a hole in the center | OpenAI, Copilot, Meta AI | High |
| A gradient orb | Siri, the voice mode of ChatGPT, ElevenLabs | High for voice products |
| A swirl or a spiral | Apple Intelligence | Medium to high |
| A brain, a node graph or a circuit | Stock AI marks | High, and it looks like a template |
| A letter in a rounded square, or a cube | Runway, Cursor | Medium |
| Pixels and blocks | Mistral | Low to medium |

Critiques of the sameness: [VelvetShark](https://velvetshark.com/ai-company-logos-that-look-like-buttholes), [Kottke](https://kottke.org/25/04/0046624-why-do-ai-company-logos), [NN/g on the sparkle icon](https://www.nngroup.com/articles/ai-sparkles-icon-problem/), [Slate](https://slate.com/technology/2025/12/artificial-intelligence-tools-icon-google-gemini-chatgpt-design.html), [Ebaq](https://www.ebaqdesign.com/blog/ai-startups-logos).

The old mark uses none of these tropes. Its problem is the near copy of the layers icon.

## Open directions

| Direction | What it shows | Risk of a collision |
| --- | --- | --- |
| Keyframe curve | Two keyframes and an eased curve between them, as in a graph editor | Low to medium. A single diamond is a common shape, so the mark needs the curve or the track. |
| Bezier c | The letter c as one bezier curve, with its handles | Low. Pen-tool icons show handles, but not as a c. |
| Onion c | Three frames of a c, the oldest frame the faintest | Low. Keep the offset on a curve, because straight motion trails are common. |
| Keyed c | A c whose two ends are keyframes | Low |
| Key set | The linear, easy-ease and auto keyframes on one track | Low |
| Safe area | The action-safe and title-safe brackets around one keyframe | Medium. Camera and scan apps use brackets. |
| Registration playhead | A registration crosshair whose vertical line is a playhead | Low to medium |
| Timecode | `c:01`, a frame count as the mark | Low |
| Cursors and keyframe | A person and an agent point at one keyframe | Medium. Figma and many tools for collaboration use cursors. |

Dribbble has only two shots with the tag "keyframe logo" ([Dribbble](https://dribbble.com/tags/keyframe-logo)). We found no software brand that uses the keyframe glyph of After Effects as its mark. Motion designers know the glyph: in After Effects, the diamond is a linear keyframe ([School of Motion](https://schoolofmotion.com/blog/after-effects-keyframe-types)).

## Limits of this research

- We checked only the shape of the Lucide icon against its source SVG. The other shapes come from search results.
- This is not a trademark search.

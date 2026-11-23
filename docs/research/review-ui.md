# Research: the review UI for cograph

*Date of research: 2026-11-23. Status: a recommendation, not a decision.*

cograph needs a desktop client with these parts:

- A sidebar of projects and threads.
- A transcript pane for each thread.
- A video review pane with frame accuracy: play, scrub, frame step, loop range, A/B compare (side by side and wipe), and an audio waveform with synchronized playback.
- Annotations on frames: pen, shapes, text, notes on one frame or on a frame range, and threads of comments.
- Infinite-canvas boards for storyboards and styleframes. An agent makes the boards. The user adds notes, marks passes, and approves.

This report answers five questions. The recommendation is at the start. The evidence follows.

## Recommendation

**Primary stack: native Rust, egui/eframe on wgpu, with a decoder that cograph owns.**

| Layer | Choice |
| --- | --- |
| Window, layout, sidebar, transcript | `eframe` + `egui` (covey already uses egui 0.32) |
| GPU | `wgpu` through `egui_wgpu::Callback` for the video quad, the wipe shader and the YUV-to-RGB conversion |
| Decode | FFmpeg through `rsmpeg` or `ffmpeg-next` (in-process), on a decode thread with a frame cache |
| Review media | Intra-only proxies that the render pipeline writes: ProRes 422 Proxy/LT, DNxHR LB, or MJPEG. Keep the H.264 delivery file for "watch as the client sees it". |
| Audio | `cpal` output; the audio clock is the master clock. A precomputed peak file for the waveform. |
| Annotations | cograph's own JSON model: normalized coordinates and OpenTimelineIO (OTIO) `RationalTime`. Export to ORI Annotations (OTIO) for OpenRV and xStudio. |
| Boards | A custom infinite canvas on egui (`egui::Scene` for pan and zoom, `egui::Painter` for shapes). Move the board renderer to `vello` if the scene count gets too large for egui's tessellator. |

The reasons:

1. **Frame accuracy needs control of the decoder.** A review tool must show frame N when the user asks for frame N. HTML `<video>` does not give that guarantee. An in-process FFmpeg decoder with intra-only proxies does.
2. **covey already made this choice.** The covey desktop spike (`/home/dylan/covey/desktop`) is a cargo workspace with `eframe`/`egui` 0.32, `tokio`, `image` and `ab_glyph`. It has a protocol crate and a client crate that cograph can copy. Its video path pipes raw RGBA frames from an `ffmpeg` subprocess at 480 px and 12 fps, with no audio. That path is correct for a transcript thumbnail. It is not sufficient for review, and `docs/DESKTOP.md` says so: "Audio would want a mixer, a clock and a volume control".
3. **egui has the necessary hooks.** `egui_wgpu::Callback` lets the app draw a wgpu pass inside an egui rectangle. `Painter` draws strokes, shapes and text in screen space with a transform. That is all that an annotation layer needs.
4. **No license trap.** egui, wgpu, cpal and vello are MIT/Apache. FFmpeg is LGPL if you build it without GPL parts. The best web canvas (tldraw) now costs money for commercial use.

**Fallback stack: Tauri v2 with a web UI.**

Use this fallback if the board feature turns out to be most of the product and a native canvas costs too much time.

- A Rust core (the same crates: protocol, client, FFmpeg proxy generation, annotation store).
- A React UI. Excalidraw (MIT) or tldraw (paid license) for the boards.
- The review player decodes with WebCodecs into a `<canvas>`, or plays a frame sequence (JPEG/WebP) that the Rust core serves through a Tauri custom protocol. Do not rely on `<video>.currentTime` for frame steps.
- Make sure the Linux build bundles GStreamer (`bundleMediaFramework: true`). WebKitGTK plays media through the system GStreamer, and plain H.264 MP4 files fail without the correct plugins.

**Do not use the terminal for review.** The terminal can stay a place for notifications and thumbnails (see section 1).

## 1. Can video be done in a terminal?

**Verdict: you can show video in some terminals, but you cannot do review there.** Use the terminal for a preview, not for approval.

The facts:

- **The kitty graphics protocol** sends pixel images with escape sequences. It supports animation frames and layers. mpv has `--vo=kitty`. One report measured 27.8 fps at 1280x800 and 10.8 fps at 3840x2160 ([kitty discussion #3673](https://github.com/kovidgoyal/kitty/discussions/3673)). With POSIX shared memory on the same machine, a test reached 30 and 60 fps at 1280x667. With base64 through the PTY, the same test reached about 25 fps ([libtsm issue #54](https://github.com/aaronsb/libtsm/issues/54), [pyterm issue #631](https://github.com/Lillecarl/pyterm/issues/631)). The mpv manual tells you to use `--profile=sw-fast` to get "decent performance" ([mpv manual](https://www.mankier.com/1/mpv)).
- **Over SSH, the cost is bandwidth.** Each frame goes as base64 through the PTY, about 0.9 MB for each 640x360 frame. Shared memory only works on the local machine.
- **Sixel** is older and slower. Each frame is a palette image that the terminal must parse. mpv's `--vo=sixel` needs the same `sw-fast` profile.
- **iTerm2 inline images** send a full file (PNG/JPEG) for each image. The protocol does not have a frame-replace operation. It is acceptable for a still image and bad for video.
- **Audio is not part of any terminal protocol.** mpv in a terminal plays audio through the local sound system, not through the terminal. Over SSH, there is no audio. Some tools (for example `kitim`) decode with FFmpeg and play audio with CPAL on the local machine ([kitim](https://github.com/wensheng/kitim)). Reviews without sound are not acceptable for motion graphics.
- **The input model is too small.** A terminal reports the mouse in cells, not pixels. Most terminals do not send pressure, hover or pixel scroll. covey's `DESKTOP.md` makes the same point. Pen annotation on a frame is not practical.
- **Support is uneven.** tmux and most multiplexers block or break the graphics protocols. Each terminal supports a different subset.

The terminal is good for these tasks: a thumbnail strip in the TUI, a GIF of a pass, and a link that opens the review in the desktop client.

## 2. Rust GUI options

| Toolkit | Video texture | Custom drawing | Infinite canvas | Text | Maturity (Nov 2026) |
| --- | --- | --- | --- | --- | --- |
| **egui / eframe** | Good. `egui_wgpu::Callback` or a texture that you update each frame. Several FFmpeg video crates exist. | Good. Immediate-mode `Painter`. | `egui::Scene` gives pan and zoom. You write the rest. | Adequate for UI and chat. Limited rich text. | High. 0.33 (Dec 2025); 0.34 made wgpu the default. Used by Rerun. covey uses 0.32. |
| **iced** | Good. `Shader` widget and `shader::Pipeline` in 0.14. `iced_video_player` uses GStreamer with GPU color conversion. | Good. `Canvas` widget. | Write it yourself. | Good (cosmic-text). | Medium-high. 0.14.0 on 2025-12-07, after 15 months. Elm architecture. |
| **gpui (Zed)** | Weak outside macOS. Zed has a macOS surface for CoreVideo buffers (screen share). No public cross-platform video path. | Good. | Write it yourself. | Excellent. Zed-quality text. | Changing. On 2026-11-23 Zed announced a standalone repository and a new crates.io release. The crates.io version (0.2.2) was frozen for about a year. Community forks fill the gap. |
| **Slint** | Good. Imports a `wgpu::Texture` as a `slint::Image`. `slint-gstreamer-video` exists. | Medium. Declarative `.slint` markup; custom drawing through textures. | Not a good fit. | Good. | High for embedded. License is GPL, royalty-free (with attribution) or commercial. |
| **Makepad** | Has a video widget, mostly for mobile. | Excellent. Shader DSL. | Possible. | Good. | 1.0 in May 2025, with a small community and little documentation. |
| **Xilem / Masonry + vello** | No video path. | Excellent (vello). | Good base. | Good (parley). | Alpha. vello 0.8; Masonry now uses the `imaging` abstraction. |
| **Tauri v2** | HTML video and WebCodecs. Linux depends on WebKitGTK and GStreamer plugins. | Canvas 2D, SVG, WebGL. | tldraw, Excalidraw, React Flow. | Browser-grade. | High. |
| **Dioxus** | In webview mode, the same as Tauri. Dioxus Native (Blitz on wgpu) is in alpha. | Webview: same as web. | Webview: same as web. | Webview: browser. | 0.7 stable; dioxus-native 0.8.0-alpha.3 (2026-10-16). |

Notes:

- **egui** is the lowest-risk native choice. It has the most examples of video in a GPU texture ([egui-video](https://github.com/v0l/egui-video), [egui-video-player](https://github.com/svdragster/egui-video-player)). A CPU decode with `write_texture` at 1080p30 costs about 249 MB/s. That cost is acceptable. Zero-copy is a later optimization ([wgpu video pipeline post](https://ginokent.github.io/en/posts/2026-03-04-wgpu-video-playback-pipeline/)). The weak part is text: long transcripts with markdown need `egui_commonmark` and careful layout caches.
- **iced** is the second choice if the team prefers retained state and the Elm architecture. Its `Shader` widget is a clean place for a video quad.
- **gpui** has the best text and the best feel, but the API is not stable. Its video story is macOS-only. Look again in 2027 when the standalone crate exists.
- **Tauri** makes boards and rich text easy. It makes frame-accurate video and Linux media harder. On Linux, WebKitGTK plays media through GStreamer, and AppImages need `bundleMediaFramework` before H.264 files play ([Tauri AppImage docs](https://v2.tauri.app/distribute/appimage/), [tauri #14656](https://github.com/tauri-apps/tauri/issues/14656)). WebKit on macOS plays ProRes. Chromium-based webviews do not.

## 3. Video decode and playback in Rust

### Libraries

- **FFmpeg bindings.** `ffmpeg-next` 9.0.0 (August 2026) supports FFmpeg 3.4 to 8.0. It is in maintenance mode: the maintainer fixes bugs, but new APIs need community PRs ([lib.rs](https://lib.rs/crates/ffmpeg-next)). `rsmpeg` follows new FFmpeg versions more closely. `ffmpeg-sys-next` is the raw layer. FFmpeg has the widest codec support, including ProRes, DNxHR and all hardware decoders (VAAPI, NVDEC/CUVID, VideoToolbox, D3D11VA). **Recommended.**
- **GStreamer (`gstreamer-rs`).** A full pipeline with clock and A/V sync built in. Seek with `SeekFlags::ACCURATE | FLUSH` and step with a step event ([SeekFlags docs](https://gstreamer.pages.freedesktop.org/gstreamer-rs/stable/latest/docs/gstreamer/struct.SeekFlags.html), [trick modes](https://gstreamer.freedesktop.org/documentation/additional/design/trickmodes.html)). It is a good choice if you want sync for free. The costs are a large runtime dependency, plugin packages on each OS, and a less direct path to "decode exactly frame N".
- **libmpv render API.** mpv has excellent playback and `frame-step`. The only maintained crate is `libmpv2` 6.0.0 (May 2026), and it supports OpenGL only. A wgpu host must use the software render path or a GL interop. With wgpu, frames go through system memory ([libmpv2](https://docs.rs/crate/libmpv2/latest), [mpv-wgpu](https://github.com/PoHsuanLai/mpv-wgpu)). It is a good fit for an egui `glow` build. It is a bad fit for a wgpu build. It also has less control over annotation-time frame identity.
- **video-rs.** A small, high-level wrapper on `ffmpeg-next`. Good for proxy generation scripts. Too high-level for a player.
- **rav1d.** A Rust port of dav1d (AV1 only). It passes the dav1d tests and is about 5% slower on one core ([Prossimo](https://www.memorysafety.org/blog/rav1d-perf-bounty/)). It is not relevant for review proxies. AV1 is a long-GOP delivery codec.

### Frame accuracy

Long-GOP codecs (H.264, HEVC, AV1) store most frames as differences. A seek to frame N must decode from the previous keyframe. That makes scrub slow and frame step backwards very slow. The review tools in the industry solve this with **intra-only proxies**:

- **ProRes 422 Proxy or LT** (`prores_ks`): fast software decode, 10-bit, the standard on macOS.
- **DNxHR LB/SQ**: the same idea, common on Windows and Linux.
- **MJPEG or a JPEG/WebP image sequence**: the smallest decoder, works in a browser too. 8-bit only.
- **All-intra H.264** (`-g 1`): small files and hardware decode, but fewer tools accept it.

Since cograph's agents render the motion graphics, the render step can write a proxy next to each render. Then every seek is one decode of one frame. Keep a **frame cache** (an LRU of decoded frames around the playhead, sized in MB). Decode ahead in the play direction. Use **frame numbers as the key, not seconds**. Convert with an OTIO-style `RationalTime` (value and rate) so that 23.976 and 29.97 content stays exact.

Hardware decode helps with 4K long-GOP delivery files. It does not help much with ProRes, because few GPUs decode ProRes (Apple silicon does, through VideoToolbox). Start with software decode on proxies. Add `hwaccel` for H.264/HEVC playback later.

### Audio and sync

- Use **cpal** for output. `rodio` is simpler but owns the mixing and timing. A review player needs exact control of the clock.
- Decode audio with FFmpeg and resample to the device rate with `swresample`. Push samples into a ring buffer for the cpal callback.
- **The audio clock is the master clock.** The video thread shows the frame whose timestamp is closest to the audio position minus the output latency. When audio is muted or absent, use a monotonic system clock.
- In frame step and scrub, play a short audio slice (one frame of samples) for "scrub audio", or mute.
- **The waveform:** at proxy time, compute min/max peaks for each video frame (or each 256 samples) and store them in a small file. Draw them as a mesh in the timeline. Do not decode audio to draw the timeline.

### A/B compare

Decode A and B on two decoder threads with the same frame number. Draw both textures in one wgpu pass. A uniform sets the mode: side by side, wipe (a vertical or angled split position), difference, or onion skin. Lock the two playheads by frame number. If the two versions have different lengths or frame rates, map them through the shared timeline in `RationalTime`.

## 4. Prior art in review tools

| Tool | Open? | Annotation data model | Use for cograph |
| --- | --- | --- | --- |
| **Frame.io** (Adobe) | No | A comment has `timestamp` (an integer frame from 0), an optional duration for a range, text, and `annotation`: a JSON string list of shapes, for example `{"tool":"rect","color":"#F22237","size":8,"x":0.27,"y":0.12,"w":0.31,"h":0.53}`. The coordinates are **normalized 0..1**. ([Frame.io API](https://developer.frame.io/api/reference/operation/createComment)) | The best simple model to copy: frame + range + normalized shapes + reply threads. |
| **SyncSketch** (Backlight) | No | Each note is a "sketch" (a drawing) or a "comment" (text) on a frame of an item, inside a review ([python API](https://syncsketch.github.io/python-api/)). | Reference for the review → item → frame hierarchy. |
| **ftrack Review / cineSync 5** (Backlight) | No | Notes for each frame with drawings and a thumbnail. They export to ftrack notes or PDF ([cineSync help](https://help.cinesync.backlight.co/hc/en-us/articles/13129632233367-ftrack-Studio-Integration)). | Reference for "export notes with a baked thumbnail". |
| **ShotGrid / Flow + RV** | RV is commercial; OpenRV is open | RV stores paint strokes as `pen` components in GTO session files: points, width, color, brush, frame. Shapes and text arrived in RV 2026.0 and OpenRV in 2026 ([RV 2026.0](https://community.shotgridsoftware.com/t/rv-2026-0-0-release-is-available/20868)). | A reference for a stroke model. |
| **OpenRV** (ASWF) | Apache-2.0 | As above (GTO). Has an OTIO annotation reader with shapes and text. | Do not embed: it is a large C++/Qt app. Use it as a second viewer through ORI interchange. |
| **xStudio** (DNEG, ASWF) | Apache-2.0 | Annotations, notes, Python API, C++ plugins ([ASWF](https://www.aswf.io/news/xstudio/)). | Same as OpenRV: a peer viewer, not an embedded part. |
| **DJV** (Darby Johnston) | BSD-3 | 3.6 (Sept 2026) added a shot review toolset with annotations. Built on tlRender, which is based on OTIO ([CG Channel](https://www.cgchannel.com/2026/09/get-free-vfx-image-viewer-and-video-playback-tool-djv-3-6/)). | Read tlRender for the cache and timeline design. |
| **Kitsu** (CGWire) | AGPL-3.0 | Annotations are **Fabric.js JSON** objects for each frame of a preview file. The API changes them as `additions`, `updates` and `deletions` ([Kitsu API](https://api-docs.kitsu.cloud/operation/operation-put-actions-preview-files-parameter-update-annotations)). | A good model for synchronized editing (operations, not whole documents). Do not copy the code: the AGPL is a risk. |
| **AYON** (Ynput) | Apache-2.0 core | A web reviewables player; the Review Session addon adds annotations, version compare and sync sessions ([AYON 2025 review](https://community.ynput.io/t/ayon-2025-year-in-review/2949)). | Reference for "version compare" UX. |

### Is there an open interchange format?

**Yes, and it is new: ORI Annotations on OpenTimelineIO.** The ASWF Open Review Initiative (ORI) defines annotations as OTIO effects on an annotation track. Time uses OTIO `RationalTime` and `TimeRange`. The schemas include `PaintStart.1`, `PaintPoint.1`, `PaintEnd.1`, `PaintVertices.1`, `TextAnnotation.1`, `EllipseAnnotation.1`, `RectangleAnnotation.1`, `ArrowAnnotation.1` and `AnnotationEffect.1`. The reference toolkit is [ORIAnnotations](https://github.com/richardssam/ORIAnnotations) (Apache-2.0). It has sync plugins for OpenRV and xStudio, a web viewer, and RabbitMQ live sync. See also the [ASWF wiki page](https://lf-aswf.atlassian.net/wiki/spaces/PRWG/pages/11274625/OTIO-Based+Synchronized+Review+Messaging).

There is also a Rust path. [otio-rust](https://github.com/alchemist-editor/otio-rust) is a Rust port of OTIO with no third-party dependencies. Work to read and write ORI Annotations is open in issues #126 and #127 and PR #131.

**Recommendation for the data model:**

- Store cograph annotations in a native JSON model that is close to Frame.io's and maps 1:1 to ORI:
  - `frame` and an optional `range`, as `RationalTime` (value and rate).
  - Coordinates normalized to the media (0..1, origin at the top left, with a declared aspect ratio).
  - A shape list: `stroke` (points, pressure, width, color), `rect`, `ellipse`, `arrow`, `text`.
  - `author` (a user or an agent id), `thread_id`, `parent_id`, `status` (open, resolved), and `version_id`.
- Write the model as an operation log (add, update, delete), as Kitsu does. Then the agent and the user can edit the same note set, and the transcript can show each change.
- Add an ORI/OTIO exporter. Then a studio can open cograph notes in OpenRV or xStudio, and agents can read OTIO.

## 5. Infinite canvas

- **tldraw.** Since SDK 4.0 (September 2025) the SDK uses the "tldraw license". Production use needs a license key. A free hobby key shows a "made with tldraw" watermark. A commercial key costs about USD 6,000 each year for each team (a third-party figure; tldraw sells through sales). The key check is local; the key holds the allowed hosts, the type and the expiry date ([tldraw license key docs](https://tldraw.dev/sdk-features/license-key)). It is the best web canvas SDK. Use it only if the budget allows it.
- **Excalidraw.** MIT. Embeds as `@excalidraw/excalidraw` (React). The stable version is 0.18.x (April 2026). It uses a simple JSON scene format ([Wikipedia](https://en.wikipedia.org/wiki/Excalidraw)). The hand-drawn style is wrong for styleframes, but you can turn off "roughness". It supports image elements, so a storyboard of frames is possible.
- **How Figma renders.** Figma does not use the DOM for the canvas. It has a C++ renderer that compiles to WebAssembly with Emscripten. It drew with WebGL and now draws with WebGPU. The native builds use Dawn ([Figma blog](https://www.figma.com/blog/figma-rendering-powered-by-webgpu/)). The lesson: a fast board is a scene graph with a GPU renderer, tiles, a level-of-detail for each image, and culling. React components are not the answer. A Rust app with wgpu can use the same design.
- **Rust options.**
  - `egui::Scene` (pan and zoom container) with `Painter`. Fast to build. Good for hundreds of cards. Text at high zoom is a bitmap-font atlas, so it can look soft.
  - **vello** (Linebender): a GPU-compute 2D renderer for large vector scenes. Use it as a wgpu pass inside egui for the board, when egui's tessellator is too slow. [Graphite](https://github.com/GraphiteEditor/Graphite) is a full Rust editor on wgpu/vello and is a good reference.
  - Keep board images as GPU textures with mip levels. Load the full size only when a card is large on screen.

The board model for cograph is simple: a board is a list of cards (image, video frame, text note, sticky). Each card has a position, a size, a z order, and a status (draft, pass N, approved). Use the same annotation model as the review pane, with "card id" in place of "frame".

## Plan

1. Fork the covey desktop crates (`covey-protocol`, `covey-client`) as the base for the cograph client. Keep the sidebar and the transcript.
2. Make a `cograph-media` crate: FFmpeg decode thread, frame cache, cpal audio clock, peak files, proxy generation.
3. Make a `cograph-review` egui widget: wgpu video quad, A/B shader, timeline with waveform and loop range, frame step keys (`,` and `.`, `J K L`).
4. Make a `cograph-notes` crate: the annotation model, the operation log, and the ORI/OTIO exporter.
5. Make a `cograph-board` widget on `egui::Scene`. Measure. Move to vello only if the measurement shows a need.

Do the spike for step 2 and 3 first. It answers the largest risk (A/V sync and frame accuracy) in about one week.

## Sources

- covey desktop: `/home/dylan/covey/desktop/Cargo.toml`, `/home/dylan/covey/docs/DESKTOP.md`
- Terminal: [kitty discussion #3673](https://github.com/kovidgoyal/kitty/discussions/3673), [mpv manual](https://www.mankier.com/1/mpv), [libtsm #54](https://github.com/aaronsb/libtsm/issues/54), [pyterm #631](https://github.com/Lillecarl/pyterm/issues/631), [sixel-video](https://github.com/CryptoDragonLady/sixel-video), [kitim](https://github.com/wensheng/kitim), [timg overview](https://www.linuxlinks.com/timg-terminal-image-video-viewer/2/)
- GUI: [egui](https://github.com/emilk/egui), [egui PaintCallback](https://docs.rs/egui/latest/egui/struct.PaintCallback.html), [egui-video](https://github.com/v0l/egui-video), [egui-video-player](https://github.com/svdragster/egui-video-player), [iced 0.14.0](https://github.com/iced-rs/iced/releases/tag/0.14.0), [iced_video_player](https://lib.rs/crates/iced_video_player), [gpui standalone news](https://alphasignal.ai/news/zed-breaks-gpui-out-of-its-editor-monorepo-into-a-standalone-rust-package), [gpui-unofficial](https://github.com/iamnbutler/gpui-unofficial), [Slint wgpu textures PR #8278](https://github.com/slint-ui/slint/pull/8278), [slint-gstreamer-video](https://github.com/Route-8/slint-gstreamer-video), [makepad-widgets](https://lib.rs/crates/makepad-widgets), [Linebender 2026 Q1](https://linebender.org/blog/tmil-25/), [dioxus-native](https://lib.rs/crates/dioxus-native), [Dioxus 0.7](https://dioxuslabs.com/blog/release-070/), [Tauri AppImage](https://v2.tauri.app/distribute/appimage/), [tauri #14656](https://github.com/tauri-apps/tauri/issues/14656)
- Video: [ffmpeg-next](https://lib.rs/crates/ffmpeg-next), [state of media in Rust 2026](https://dev.to/yeauty/the-state-of-media-processing-in-rust-2026-what-each-crate-actually-covers-2k2c), [gstreamer SeekFlags](https://gstreamer.pages.freedesktop.org/gstreamer-rs/stable/latest/docs/gstreamer/struct.SeekFlags.html), [GStreamer trick modes](https://gstreamer.freedesktop.org/documentation/additional/design/trickmodes.html), [libmpv2](https://docs.rs/crate/libmpv2/latest), [mpv-wgpu](https://github.com/PoHsuanLai/mpv-wgpu), [rav1d bounty](https://www.memorysafety.org/blog/rav1d-perf-bounty/), [wgpu video pipeline](https://ginokent.github.io/en/posts/2026-03-04-wgpu-video-playback-pipeline/), [requestVideoFrameCallback](https://web.dev/articles/requestvideoframecallback-rvfc), [WebCodecs scrub research](https://github.com/roman01la/ripley/blob/master/docs/video-scrubbing-webcodecs-research.md)
- Review tools: [Frame.io create comment](https://developer.frame.io/api/reference/operation/createComment), [SyncSketch python API](https://syncsketch.github.io/python-api/), [cineSync ftrack integration](https://help.cinesync.backlight.co/hc/en-us/articles/13129632233367-ftrack-Studio-Integration), [RV 2026.0](https://community.shotgridsoftware.com/t/rv-2026-0-0-release-is-available/20868), [OpenRV releases](https://github.com/AcademySoftwareFoundation/OpenRV/releases), [gto-js](https://github.com/lifeart/gto-js), [xStudio at ASWF](https://www.aswf.io/news/xstudio/), [DJV 3.6](https://www.cgchannel.com/2026/09/get-free-vfx-image-viewer-and-video-playback-tool-djv-3-6/), [Kitsu annotations API](https://api-docs.kitsu.cloud/operation/operation-put-actions-preview-files-parameter-update-annotations), [Kitsu review guide](https://kitsu.cg-wire.com/guides/review-publishing/review/), [AYON 2025 review](https://community.ynput.io/t/ayon-2025-year-in-review/2949), [ORIAnnotations](https://github.com/richardssam/ORIAnnotations), [ASWF ORI OTIO sync](https://lf-aswf.atlassian.net/wiki/spaces/PRWG/pages/11274625/OTIO-Based+Synchronized+Review+Messaging), [otio-rust](https://github.com/alchemist-editor/otio-rust), [otio-rust ORI epic #126](https://github.com/alchemist-editor/otio-rust/issues/126)
- Canvas: [tldraw license key](https://tldraw.dev/sdk-features/license-key), [tldraw v4 licensing notes](https://tldraw.dev/blog/20-things-i-wish-ai-chatbots-knew-about-tldraw), [Excalidraw](https://en.wikipedia.org/wiki/Excalidraw), [Figma WebGPU](https://www.figma.com/blog/figma-rendering-powered-by-webgpu/), [Graphite](https://github.com/GraphiteEditor/Graphite), [vello](https://lib.rs/crates/vello)

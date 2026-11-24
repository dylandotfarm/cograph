---
name: sound-design
description: Make and place sound in a cograph project — preset cues, synth cues, imported music, placement on frames, and the loudness check. Use when a shot, a sequence or the edit needs sound.
---

# Sound in cograph

1. Make a cue file in `sound/<id>.json`. Start from a preset (`whoosh`, `impact`, `riser`, `click`, `pop`, `pad`, `beat`). Make a synth cue when no preset fits. Bring in music or voice with `cograph import <file> --as assets/sound/<name>.wav`, then write an `asset` cue for it. The `cograph-format` skill has the fields.
2. Place the cue on a frame: `"audio": [{ "cue": "<id>", "at": <frame>, "gain": 0.8 }]` in a shot, a sequence or `edit.json`.
3. Sync to picture. A hit lands on the frame where the motion lands, or one frame before it. A whoosh starts 4 to 8 frames before the move that it covers. Find the frames with `cograph still`.
4. Render and read the loudness check. The target is the `loudness` of `cograph.json` (default -16 LUFS), and the peak must stay under -1 dBFS. Change `gain` to fix it: -6 dB is a gain of 0.5.
5. A pad or music under the picture usually sits 8 to 12 dB under the effects. A cue that starts at frame 0 can click; give it an attack (`env.a`) of at least 0.01 s.

import { test } from "node:test";
import assert from "node:assert/strict";
import { assetMenuName, assetMenuNames, builtinRef, builtinsIn, hasToken, mentionQuery, refToken, renderRefLine, renderRefName, uniqueRefNames, matchRank, refsInText, unknownBracketTokens, type Ref } from "../src/api/refs.ts";
import { handleAt } from "../src/web/review/handles.ts";

const player = { renderId: "r1234567890", frame: 12, workIn: 10, workOut: 40, frames: 100, loop: false };

test("each built-in reference reads the player", () => {
  assert.deepEqual(builtinRef("playhead", player), { token: "@playhead", kind: "frame", renderId: "r1234567890", frame: 12 });
  assert.equal((builtinRef("workstart", player) as { frame: number }).frame, 10);
  assert.equal((builtinRef("workend", player) as { frame: number }).frame, 40);
  assert.equal((builtinRef("start", player) as { frame: number }).frame, 0);
  assert.equal((builtinRef("end", player) as { frame: number }).frame, 99);
  assert.deepEqual(builtinRef("workarea", { ...player, loop: true }), { token: "@workarea", kind: "range", renderId: "r1234567890", frameIn: 10, frameOut: 40, loop: true });
});

test("a token is a full word, and a full stop after it ends the sentence", () => {
  assert.deepEqual(builtinsIn("loop @workarea, then go to @end."), ["workarea", "end"]);
  assert.ok(!hasToken("@startle", "@start"));
  assert.ok(!hasToken("@start.png", "@start"));
  assert.ok(!hasToken("@workstart", "@start"));
  assert.ok(!hasToken("mail me@end", "@end"));
  assert.ok(hasToken("(see\n@end", "@end"));
  assert.ok(hasToken("see @[v3 shot:intro] now", "@[v3 shot:intro]"));
});

test("a name with a space goes in brackets", () => {
  assert.equal(refToken("logo.png"), "@logo.png");
  assert.equal(refToken("v3 shot:intro"), "@[v3 shot:intro]");
  assert.equal(renderRefName({ id: "abcdef12", target: "shot:intro", version: 3, draft: false }), "v3 shot:intro");
  assert.equal(renderRefName({ id: "abcdef12", target: "shot:intro", version: null, draft: true }), "draft-abcd shot:intro");
  assert.equal(renderRefName({ id: "abcdef12", target: "file:ref.mp4", version: 1, draft: false }), "ref.mp4");
});

test("the @ menu opens only for an @ at the start of a word", () => {
  assert.deepEqual(mentionQuery("look at @work"), { at: 8, query: "work" });
  assert.deepEqual(mentionQuery("@"), { at: 0, query: "" });
  assert.deepEqual(mentionQuery("see @[v3 sh"), { at: 4, query: "v3 sh" });
  assert.equal(mentionQuery("mail me@home"), null);
  assert.equal(mentionQuery("@workarea "), null);
});

test("the line of the work area says the frames and the loop", () => {
  const r = { id: "r1234567890", target: "shot:intro", version: 3, draft: false, review: "approved" as const, info: { rate: [30, 1] as [number, number], frames: 100, width: 1, height: 1, proxyWidth: 1, proxyHeight: 1, hasAudio: false, seconds: 3 } };
  const line = renderRefLine({ token: "@workarea", kind: "range", renderId: r.id, frameIn: 10, frameOut: 40, loop: false }, r);
  assert.equal(line, "@workarea: frames 10 to 40 of v3 shot:intro (render r1234567, approved), 31 frames from frame 10 (00:00:00:10) to frame 40 (00:00:01:10). The loop is off: the player plays these frames once.");
});

test("the pointer takes the nearest handle of the work area", () => {
  // 100 frames on 1000 pixels: the in handle of frame 10 is at 100, the out handle of frame 40 at 410.
  assert.equal(handleAt(103, 1000, 100, 10, 40), "in");
  assert.equal(handleAt(405, 1000, 100, 10, 40), "out");
  assert.equal(handleAt(250, 1000, 100, 10, 40), null);
  // A work area of one frame: left of its middle is the in handle.
  assert.equal(handleAt(104, 1000, 100, 10, 10), "in");
  assert.equal(handleAt(106, 1000, 100, 10, 10), "out");
});

test("a render or an asset with the name of a built-in reference or of another entry gets its kind", () => {
  const names = uniqueRefNames([
    { name: "start", kind: "asset" },
    { name: "start", kind: "render" },
    { name: "logo.png", kind: "asset" },
    { name: "logo.png", kind: "asset" },
    { name: "intro.mp4", kind: "asset" },
    { name: "end", kind: "asset" },
  ]);
  assert.deepEqual(names, ["start (asset)", "start (render)", "logo.png (asset 1)", "logo.png (asset 2)", "intro.mp4", "end (asset)"]);
  // The name with its kind is a bracket token, so the text does not also hold the built-in token.
  assert.equal(refToken("start (asset)"), "@[start (asset)]");
  assert.ok(!hasToken("see @[start (asset)]", "@start"));
  assert.ok(hasToken("see @[start (asset)]", "@[start (asset)]"));
});

test("the @ menu gets shorter with each letter", () => {
  const names = ["playhead", "workarea", "workstart", "workend", "start", "end", "start (asset)", "v1 shot:logo"];
  const menu = (words: string) => names.filter((n) => matchRank(n, words) < 2).sort((a, b) => matchRank(a, words) - matchRank(b, words));
  assert.deepEqual(menu("s"), ["start", "start (asset)", "v1 shot:logo"]);
  assert.deepEqual(menu("st"), ["start", "start (asset)"]);
  assert.deepEqual(menu("work"), ["workarea", "workstart", "workend"]);
  assert.deepEqual(menu("logo"), ["v1 shot:logo"]);
  assert.deepEqual(menu("shot:lo"), ["v1 shot:logo"]);
  assert.deepEqual(menu("asset"), ["start (asset)"]);
});

test("a token in the text finds its reference without a pick, and the pick goes first", () => {
  const listed: Ref[] = [
    { token: "@[v1 shot:logo]", kind: "render", renderId: "r1" },
    { token: "@logo.png", kind: "asset", hash: "h1", name: "logo.png" },
    { token: "@[start (asset)]", kind: "asset", hash: "h2", name: "start" },
  ];
  // A draft that a new composer shows again, or a token that a person typed: no pick, but the list has it.
  const text = "match @[v1 shot:logo] to @logo.png, not @[v9 gone]";
  assert.deepEqual(refsInText(text, listed).map((r) => r.token), ["@[v1 shot:logo]", "@logo.png"]);
  const picked: Ref = { token: "@logo.png", kind: "asset", hash: "h0", name: "logo.png" };
  assert.equal((refsInText(text, [picked, ...listed]).find((r) => r.token === "@logo.png") as { hash: string }).hash, "h0");
  assert.deepEqual(unknownBracketTokens(text, refsInText(text, listed)), ["@[v9 gone]"]);
});

test("an asset is in the @ menu by the name of its file in the project, not by the name of the file that came in", () => {
  assert.equal(assetMenuName({ name: "1128-051855-3c54_2.png", branches: [{ branch: "cograph/2b40c136", path: "assets/images/mainCharacter.png" }] }), "mainCharacter.png");
  assert.equal(assetMenuName({ name: "logo.svg", branches: [] }), "logo.svg");
  assert.equal(assetMenuName({ name: "thumb.png", branches: [{ branch: "extensions", path: "p.x.team-boards/frame-2" }] }), "thumb.png");
});

test("two assets with the same file name are in the @ menu by their folder and their file name", () => {
  const at = (path: string) => ({ name: "x.jpg", branches: [{ branch: "main", path }] });
  assert.deepEqual(assetMenuNames([at("assets/frames/walkClip/072.jpg"), at("assets/frames/walkClipFirst/072.jpg"), at("assets/images/canyon.png")]),
    ["walkClip/072.jpg", "walkClipFirst/072.jpg", "canyon.png"]);
});

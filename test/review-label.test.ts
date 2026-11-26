import { test } from "node:test";
import assert from "node:assert/strict";
import { versionLabel } from "../src/web/review/label.ts";

test("the version menu shows the version, the target and the time only", () => {
  const created = new Date(2026, 10, 25, 17, 50).toISOString();
  const when = new Date(created).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  assert.equal(versionLabel({ draft: false, version: 2, target: "shot:eel-bike", created }), `v2 shot:eel-bike · ${when}`);
  assert.equal(versionLabel({ draft: true, version: 3, target: "shot:eel-bike", created }), `draft shot:eel-bike · ${when}`);
});

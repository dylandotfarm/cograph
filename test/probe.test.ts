/**
 * The probe: the parsers of each OS read saved output of system_profiler,
 * the registry, winget, Get-AppxPackage, flatpak, snap and the other
 * sources, and map each app to its ID in the table of known apps.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appByBundle, appByName, appByExe, routesOn, appById } from "../src/node/apps.ts";
import { compareVersions, mergeFound, type Found } from "../src/node/probe-common.ts";
import { adobeUninstall, parseAdbarg, parseSystemProfiler } from "../src/node/probe-macos.ts";
import { parseAppx, parseRegistry, parseWinget } from "../src/node/probe-windows.ts";
import { desktopApps, parseDesktop, parseFlatpak, parseSnap, pathApps } from "../src/node/probe-linux.ts";
import { instanceLimits, parseBlenderAddons, parseMacGpus, parseMx1, pluginNames, pluginsOf } from "../src/node/probe-extras.ts";
import { inventoryApp, probe } from "../src/node/probe.ts";
import { Inventory } from "../src/api/inventory.ts";
import { InventoryFeed, toolsTable } from "../src/cli/tools.ts";

const fixture = (name: string) => readFileSync(join(import.meta.dirname, "fixtures", "probe", name), "utf8");
const brief = (list: Found[]) => list.map((f) => [f.app.id, f.version, f.edition ?? null]);

test("the table maps bundle IDs, names and programs to one app ID", () => {
  assert.equal(appByBundle("com.adobe.AfterEffects")?.id, "com.adobe.AfterEffects");
  assert.equal(appByBundle("com.adobe.PremierePro.25")?.id, "com.adobe.PremierePro", "an entry that ends with a dot is a prefix");
  assert.equal(appByBundle("com.adobe.Lightroom"), undefined);
  assert.equal(appByName("Adobe After Effects 2026")?.id, "com.adobe.AfterEffects");
  assert.equal(appByName("Blender 4.2")?.id, "org.blenderfoundation.blender");
  assert.equal(appByName("DaVinci Resolve Studio.app")?.id, "com.blackmagic-design.DaVinciResolve");
  assert.equal(appByName("Adobe After Effects Render Engine"), undefined, "a name that only starts like an app is not the app");
  assert.equal(appByExe("aerender.exe")?.id, "com.adobe.AfterEffects");
});

test("an app instance needs macOS or Windows, and the headless route needs a program", () => {
  const ae = appById("com.adobe.AfterEffects")!;
  assert.deepEqual(routesOn(ae, "darwin", true), ["headless", "instance"]);
  assert.deepEqual(routesOn(ae, "win32", false), ["instance"]);
  assert.deepEqual(routesOn(appById("org.blenderfoundation.blender")!, "linux", true), ["headless"]);
});

test("system_profiler: the known apps, their versions and their editions", () => {
  assert.deepEqual(brief(parseSystemProfiler(fixture("system_profiler.json"))), [
    ["com.adobe.AfterEffects", "26.0.1", null],
    ["com.adobe.AfterEffects", "25.6.0", null],
    ["com.adobe.AfterEffects", "27.1.0", "beta"],
    ["org.blenderfoundation.blender", "4.5.3", null],
    ["com.blackmagic-design.DaVinciResolve", "21.1.0", "studio"],
    ["com.maxon.cinema4d", "2026.1.0", null],
  ]);
});

test("merge keeps the newest version of each app and edition, and fills what a source did not give", () => {
  const merged = mergeFound([...parseSystemProfiler(fixture("system_profiler.json")), ...parseWinget(fixture("winget.txt"))]);
  const ae = merged.filter((f) => f.app.id === "com.adobe.AfterEffects");
  assert.deepEqual(ae.map((f) => [f.version, f.edition]), [["26.0.1", null], ["27.1.0", "beta"]]);
  assert.equal(ae[0].path, "/Applications/Adobe After Effects 2026/Adobe After Effects 2026.app");
  assert.ok(compareVersions("4.10", "4.9") > 0);
  assert.equal(compareVersions("2026.1", "2026.1.0"), 0);
});

test("the Adobe .adbarg files give the SAP code and the version", () => {
  const f = parseAdbarg(fixture("after-effects.adbarg"));
  assert.equal(f.sapCode, "AEFT");
  assert.equal(f.productVersion, "26.0.1");
  const dir = mkdtempSync(join(tmpdir(), "cograph-adbarg-"));
  writeFileSync(join(dir, "AEFT_26_0.adbarg"), fixture("after-effects.adbarg"));
  writeFileSync(join(dir, "notes.txt"), "--sapCode=PHSP\n");
  assert.deepEqual(brief(adobeUninstall(dir)), [["com.adobe.AfterEffects", "26.0.1", null]]);
});

test("the registry: the known apps of the Uninstall keys, with their install folders", () => {
  const found = parseRegistry(fixture("reg-uninstall.txt"));
  assert.deepEqual(brief(found), [
    ["org.blenderfoundation.blender", "4.2.3", null],
    ["com.adobe.AfterEffects", "26.0.1", null],
    ["com.blackmagic-design.DaVinciResolve", "20.2.1", "free"],
  ]);
  assert.equal(found[0].path, "C:\\Program Files\\Blender Foundation\\Blender 4.2", "the last backslash goes");
});

test("winget: the columns come from the header, after the progress text", () => {
  assert.deepEqual(brief(parseWinget(fixture("winget.txt"))), [
    ["org.blenderfoundation.blender", "4.2.3", null],
    ["com.cockos.reaper", "7.22", null],
    ["com.adobe.Photoshop", "27.0.0", null],
  ]);
  assert.deepEqual(parseWinget("No installed package found matching input criteria."), []);
});

test("Get-AppxPackage: a package name matches by its last part", () => {
  assert.deepEqual(brief(parseAppx(fixture("appx.json"))), [["com.seriflabs.affinity", "2.5.7.0", null]]);
  assert.deepEqual(brief(parseAppx('{"Name":"SerifEuropeLtd.AffinityPhoto2","Version":"2.5.7.0"}')), [["com.seriflabs.affinity", "2.5.7.0", null]], "one package is an object, not a list");
});

test("flatpak and snap: the known packages and their versions", () => {
  assert.deepEqual(brief(parseFlatpak(fixture("flatpak.txt"))), [
    ["org.blenderfoundation.blender", "4.5.3", null],
    ["org.inkscape.Inkscape", "1.4", null],
    ["com.cockos.reaper", "7.22", null],
  ]);
  assert.deepEqual(brief(parseSnap(fixture("snap.txt"))), [
    ["org.blenderfoundation.blender", "4.2.3", null],
    ["org.gimp.GIMP", "2.10.38", null],
  ]);
});

test(".desktop files: the Name of the Desktop Entry group, or the program of its Exec", () => {
  assert.deepEqual(parseDesktop(fixture("krita.desktop")), { name: "Krita", exec: "krita %F" });
  const dir = mkdtempSync(join(tmpdir(), "cograph-desktop-"));
  writeFileSync(join(dir, "krita.desktop"), fixture("krita.desktop"));
  writeFileSync(join(dir, "bl.desktop"), "[Desktop Entry]\nName=My 3D tool\nExec=\"/opt/blender/blender\" %f\n");
  writeFileSync(join(dir, "other.desktop"), "[Desktop Entry]\nName=Text Editor\nExec=gedit\n");
  assert.deepEqual(desktopApps([dir]).map((f) => f.app.id).sort(), ["org.blenderfoundation.blender", "org.kde.krita"]);
});

test("the programs on the PATH, and the version that the first program prints", async () => {
  const bin = mkdtempSync(join(tmpdir(), "cograph-path-"));
  writeFileSync(join(bin, "blender"), "#!/bin/sh\necho 'Blender 4.5.3 LTS'\n");
  chmodSync(join(bin, "blender"), 0o755);
  const found = await pathApps(bin);
  assert.deepEqual(brief(found), [["org.blenderfoundation.blender", "4.5.3", null]]);
  assert.equal(found[0].exe, join(bin, "blender"));
  const app = await inventoryApp({ ...found[0], exe: null }, "linux");
  assert.deepEqual(app.routes, [], "Blender with no program has no route on Linux");
});

test("plug-ins: the files and bundles of the folders, the folders of Cinema 4D, and the add-ons of Blender", async () => {
  const root = mkdtempSync(join(tmpdir(), "cograph-plugins-"));
  const ae = join(root, "Adobe After Effects 2026");
  mkdirSync(join(ae, "Plug-ins", "Effects", "Keying"), { recursive: true });
  mkdirSync(join(ae, "Plug-ins", "Element.plugin", "Contents"), { recursive: true });
  mkdirSync(join(ae, "Scripts", "ScriptUI Panels"), { recursive: true });
  writeFileSync(join(ae, "Plug-ins", "Effects", "Keying", "Keylight.plugin"), "");
  writeFileSync(join(ae, "Plug-ins", "Effects", "readme.txt"), "");
  writeFileSync(join(ae, "Scripts", "ScriptUI Panels", "Duik Angela.jsx"), "");
  const found: Found = { app: appById("com.adobe.AfterEffects")!, name: "Adobe After Effects 2026", version: "26.0.1", path: join(ae, "Adobe After Effects 2026.app"), source: "test" };
  assert.deepEqual(await pluginsOf(found, "darwin"), ["Duik Angela", "Element", "Keylight"]);
  const c4d = join(root, "c4d", "plugins");
  mkdirSync(join(c4d, "X-Particles"), { recursive: true });
  mkdirSync(join(c4d, "Insydium", "deep"), { recursive: true });
  assert.deepEqual(pluginNames(c4d, 2, true), ["Insydium", "X-Particles"]);
  assert.deepEqual(parseBlenderAddons(fixture("blender-addons.txt")), ["cycles", "io_scene_fbx", "node_wrangler", "bl_ext.user_default.molecular_nodes"]);
  assert.deepEqual(parseBlenderAddons("Blender quit"), []);
});

test("the Maxon licenses, the GPUs of a Mac, and the instances that the config allows", () => {
  assert.deepEqual(parseMx1(fixture("mx1-license-list.txt")), [
    { vendor: "Maxon", product: "Maxon One", detail: "active 2027-03-01" },
    { vendor: "Maxon", product: "Redshift", detail: "active 2027-03-01" },
  ]);
  assert.deepEqual(parseMacGpus('{"SPDisplaysDataType":[{"_name":"kHW_AppleM3MaxItem","sppci_model":"Apple M3 Max"}]}'), ["Apple M3 Max"]);
  const config = join(mkdtempSync(join(tmpdir(), "cograph-config-")), "config.json");
  writeFileSync(config, JSON.stringify({ instances: { "com.adobe.AfterEffects": 3, "org.ffmpeg.ffmpeg": 8 } }));
  const apps = [{ id: "com.adobe.AfterEffects", routes: ["instance"] }, { id: "com.adobe.Photoshop", routes: ["instance"] }, { id: "org.ffmpeg.ffmpeg", routes: ["headless"] }];
  assert.deepEqual(instanceLimits(apps, config), { "com.adobe.AfterEffects": 3, "com.adobe.Photoshop": 1, "org.ffmpeg.ffmpeg": 8 });
  assert.deepEqual(instanceLimits(apps, join(config, "none")), { "com.adobe.AfterEffects": 1, "com.adobe.Photoshop": 1 });
});

test("the probe of this machine gives an inventory that matches its schema", async () => {
  const inv = await probe({ configFile: "/nonexistent", cacheDir: mkdtempSync(join(tmpdir(), "cograph-probe-")) });
  assert.ok(Inventory.safeParse(inv).success);
  assert.ok(inv.capacity.cpus > 0 && inv.capacity.memory > 0);
});

test("cograph tools prints one line for each app on each machine", () => {
  assert.match(toolsTable([]), /no machine/);
  const out = toolsTable([
    { app: "com.adobe.AfterEffects", name: "After Effects", machine: "mac1", platform: "darwin", version: "26.0.1", edition: null, routes: ["headless", "instance"], plugins: [], instances: { max: 2, free: 2 }, last_seen: "" },
    { app: "org.ffmpeg.ffmpeg", name: "FFmpeg", machine: "box", platform: "linux", version: null, edition: null, routes: ["headless"], plugins: [], instances: null, last_seen: "" },
  ]).split("\n");
  assert.match(out[0], /^APP\s+ID\s+MACHINE\s+VERSION\s+ROUTES\s+FREE$/);
  assert.match(out[1], /^After Effects\s+com\.adobe\.AfterEffects\s+mac1 \(darwin\)\s+26\.0\.1\s+headless,instance\s+2\/2$/);
  assert.match(out[2], /^FFmpeg .* box \(linux\)\s+\?\s+headless\s+-$/);
});

test("the worker sends its inventory once, then again only when the next probe is due", async () => {
  let runs = 0;
  const inv = { n: 0 } as unknown as Inventory;
  const feed = new InventoryFeed(60_000, async () => { runs++; return inv; });
  assert.equal(feed.take(), undefined, "the first claim goes out while the probe runs");
  await new Promise((r) => setImmediate(r));
  assert.equal(feed.take(), inv);
  feed.sent();
  assert.equal(feed.take(), undefined);
  assert.equal(runs, 1);
});

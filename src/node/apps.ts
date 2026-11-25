/**
 * The table of known creative apps.
 *
 * The probe finds an app by a bundle ID (macOS), a display name (the Windows
 * registry, winget, a .desktop file), an Adobe SAP code, a flatpak or snap ID,
 * or an executable on the PATH. This table maps each of them to one app ID,
 * for example `com.adobe.AfterEffects`. The skills of the library name an app
 * by the same ID.
 */
import type { ToolRoute } from "../api/inventory.js";

export interface KnownApp {
  /** The app ID: the bundle ID of the main macOS app, or a name of that form. */
  id: string;
  name: string;
  /** The macOS bundle IDs. A prefix ends with a dot. */
  bundleIds?: string[];
  /** A display name of the app in system_profiler, the registry, winget or a .desktop file. */
  names: RegExp;
  /** The Adobe SAP code of the app, as the .adbarg files give it. */
  sapCode?: string;
  /** The command-line programs of the app. The first one also gives the version. */
  exes?: string[];
  /** The argument that makes the first program print its version. */
  versionArg?: string;
  flatpak?: string[];
  snap?: string[];
  /** What an agent can do with the app (section 2 of the research note). */
  routes: ToolRoute[];
}

export const KNOWN_APPS: KnownApp[] = [
  { id: "com.adobe.AfterEffects", name: "After Effects", bundleIds: ["com.adobe.AfterEffects"], names: /^Adobe After Effects( \d{4}| CC)?( \(Beta\))?$/i, sapCode: "AEFT", exes: ["aerender"], routes: ["headless", "instance"] },
  { id: "com.adobe.PremierePro", name: "Premiere Pro", bundleIds: ["com.adobe.PremierePro."], names: /^Adobe Premiere Pro( \d{4}| CC)?( \(Beta\))?$/i, sapCode: "PPRO", routes: ["instance"] },
  { id: "com.adobe.Photoshop", name: "Photoshop", bundleIds: ["com.adobe.Photoshop"], names: /^Adobe Photoshop( \d{4}| CC)?( \(Beta\))?$/i, sapCode: "PHSP", routes: ["instance"] },
  { id: "com.adobe.illustrator", name: "Illustrator", bundleIds: ["com.adobe.illustrator"], names: /^Adobe Illustrator( \d{4}| CC)?( \(Beta\))?$/i, sapCode: "ILST", routes: ["instance"] },
  { id: "com.adobe.ame", name: "Media Encoder", bundleIds: ["com.adobe.ame."], names: /^Adobe Media Encoder( \d{4}| CC)?$/i, sapCode: "AME", routes: ["instance"] },
  { id: "com.adobe.Audition", name: "Audition", bundleIds: ["com.adobe.Audition"], names: /^Adobe Audition( \d{4}| CC)?$/i, sapCode: "AUDT", routes: ["instance"] },
  { id: "com.adobe.InDesign", name: "InDesign", bundleIds: ["com.adobe.InDesign"], names: /^Adobe InDesign( \d{4}| CC)?$/i, sapCode: "IDSN", routes: ["instance"] },
  { id: "com.adobe.Animate", name: "Animate", bundleIds: ["com.adobe.Animate", "com.adobe.flash"], names: /^Adobe Animate( \d{4}| CC)?$/i, sapCode: "FLPR", routes: ["instance"] },
  { id: "com.adobe.substance3d.painter", name: "Substance 3D Painter", bundleIds: ["com.adobe.substance3d.painter"], names: /^Adobe Substance 3D Painter$/i, routes: ["instance"] },
  { id: "org.blenderfoundation.blender", name: "Blender", bundleIds: ["org.blenderfoundation.blender"], names: /^Blender( \d+(\.\d+)*)?$/i, exes: ["blender"], versionArg: "--version", flatpak: ["org.blender.Blender"], snap: ["blender"], routes: ["headless", "instance"] },
  { id: "com.maxon.cinema4d", name: "Cinema 4D", bundleIds: ["net.maxon.cinema4d", "com.maxon.cinema4d"], names: /^(Maxon )?Cinema 4D( \d{4}(\.\d+)*)?$/i, exes: ["c4dpy", "Commandline"], routes: ["headless", "instance"] },
  { id: "com.autodesk.maya", name: "Maya", bundleIds: ["com.autodesk.Maya"], names: /^(Autodesk )?Maya( \d{4})?$/i, exes: ["mayapy", "maya"], routes: ["headless", "instance"] },
  { id: "com.sidefx.houdini", name: "Houdini", bundleIds: ["com.sidefx.houdini"], names: /^Houdini( (FX|Core|Indie|Apprentice))?( \d+(\.\d+)*)?$/i, exes: ["hython", "houdini"], routes: ["headless", "instance"] },
  { id: "com.foundry.nuke", name: "Nuke", bundleIds: ["com.foundry.nuke"], names: /^Nuke(X|Studio)?\s?\d*(\.\d+)*(v\d+)?$/i, exes: ["nuke", "Nuke"], routes: ["headless", "instance"] },
  { id: "com.epicgames.UnrealEditor", name: "Unreal Editor", bundleIds: ["com.epicgames.UnrealEditor"], names: /^Unreal (Engine|Editor)( \d+(\.\d+)*)?$/i, exes: ["UnrealEditor-Cmd"], routes: ["headless", "instance"] },
  { id: "com.unity3d.UnityEditor", name: "Unity", bundleIds: ["com.unity3d.UnityEditor5.x", "com.unity3d.unityhub"], names: /^Unity( Hub| \d+(\.\d+)*\w*)?$/i, exes: ["unity", "Unity"], routes: ["headless", "instance"] },
  { id: "ca.derivative.TouchDesigner", name: "TouchDesigner", bundleIds: ["ca.derivative.TouchDesigner"], names: /^TouchDesigner( \d+)?$/i, routes: ["instance"] },
  { id: "com.blackmagic-design.DaVinciResolve", name: "DaVinci Resolve", bundleIds: ["com.blackmagic-design.DaVinciResolve"], names: /^DaVinci Resolve( Studio)?$/i, exes: ["resolve"], routes: ["instance"] },
  { id: "com.apple.FinalCut", name: "Final Cut Pro", bundleIds: ["com.apple.FinalCut"], names: /^Final Cut Pro$/i, routes: ["instance"] },
  { id: "com.avid.MediaComposer", name: "Media Composer", bundleIds: ["com.avid.mediacomposer"], names: /^(Avid )?Media Composer$/i, routes: ["instance"] },
  { id: "com.avid.ProTools", name: "Pro Tools", bundleIds: ["com.avid.ProTools"], names: /^(Avid )?Pro Tools$/i, routes: ["instance"] },
  { id: "com.cockos.reaper", name: "REAPER", bundleIds: ["com.cockos.reaper"], names: /^REAPER( \(x64\))?$/i, exes: ["reaper"], flatpak: ["fm.reaper.Reaper"], routes: ["headless", "instance"] },
  { id: "com.ableton.live", name: "Ableton Live", bundleIds: ["com.ableton.live"], names: /^Ableton Live( \d+)?( Suite| Standard| Intro| Lite)?$/i, routes: ["instance"] },
  { id: "com.apple.logic10", name: "Logic Pro", bundleIds: ["com.apple.logic10"], names: /^Logic Pro( X)?$/i, routes: ["computer"] },
  { id: "com.figma.Desktop", name: "Figma", bundleIds: ["com.figma.Desktop"], names: /^Figma$/i, routes: ["instance"] },
  { id: "com.bohemiancoding.sketch3", name: "Sketch", bundleIds: ["com.bohemiancoding.sketch3"], names: /^Sketch$/i, routes: ["instance"] },
  { id: "com.seriflabs.affinity", name: "Affinity", bundleIds: ["com.seriflabs.affinity", "com.seriflabs.affinitydesigner2", "com.seriflabs.affinityphoto2"], names: /^Affinity( Designer| Photo| Publisher)?( 2)?$/i, routes: ["instance"] },
  { id: "org.inkscape.Inkscape", name: "Inkscape", bundleIds: ["org.inkscape.Inkscape"], names: /^Inkscape( \d+(\.\d+)*)?$/i, exes: ["inkscape"], versionArg: "--version", flatpak: ["org.inkscape.Inkscape"], snap: ["inkscape"], routes: ["headless"] },
  { id: "app.rive.editor", name: "Rive", bundleIds: ["app.rive.editor"], names: /^Rive$/i, exes: ["rive"], routes: ["headless", "instance"] },
  { id: "com.cavalry.Cavalry", name: "Cavalry", bundleIds: ["com.cavalry.Cavalry", "com.scenegroup.cavalry"], names: /^Cavalry$/i, routes: ["instance"] },
  { id: "org.ffmpeg.ffmpeg", name: "FFmpeg", names: /^FFmpeg$/i, exes: ["ffmpeg"], versionArg: "-version", routes: ["headless"] },
  { id: "org.gimp.GIMP", name: "GIMP", bundleIds: ["org.gimp.gimp-2.10", "org.gimp.GIMP"], names: /^GIMP( \d+(\.\d+)*)?$/i, exes: ["gimp"], versionArg: "--version", flatpak: ["org.gimp.GIMP"], snap: ["gimp"], routes: ["headless"] },
  { id: "org.kde.krita", name: "Krita", bundleIds: ["org.krita"], names: /^Krita( \(x64\))?$/i, exes: ["krita"], flatpak: ["org.kde.krita"], snap: ["krita"], routes: ["headless"] },
  { id: "org.audacityteam.audacity", name: "Audacity", bundleIds: ["org.audacityteam.audacity"], names: /^Audacity( \d+(\.\d+)*)?$/i, exes: ["audacity"], flatpak: ["org.audacityteam.Audacity"], snap: ["audacity"], routes: ["computer"] },
];

const byId = new Map(KNOWN_APPS.map((a) => [a.id, a]));

/** The known app with this ID. */
export function appById(id: string): KnownApp | undefined {
  return byId.get(id);
}

/**
 * The app ID of the table for an ID that a skill gives: the app ID, a
 * bundle ID or a flatpak ID, in any case. An unknown ID stays as it is.
 */
export function canonicalAppId(id: string): string {
  const x = id.toLowerCase();
  const a = KNOWN_APPS.find((k) => k.id.toLowerCase() === x) ?? appByBundle(id) ?? KNOWN_APPS.find((k) => k.flatpak?.some((f) => f.toLowerCase() === x));
  return a?.id ?? id;
}

/** The known app of a macOS bundle ID. A table entry that ends with a dot is a prefix. */
export function appByBundle(bundleId: string): KnownApp | undefined {
  const b = bundleId.toLowerCase();
  return KNOWN_APPS.find((a) => a.bundleIds?.some((x) => (x.endsWith(".") ? b.startsWith(x.toLowerCase()) : b === x.toLowerCase())));
}

/** The known app of a display name, for example "Adobe After Effects 2026" or "Blender 4.2". */
export function appByName(name: string): KnownApp | undefined {
  const n = name.replace(/\.app$/i, "").trim();
  return KNOWN_APPS.find((a) => a.names.test(n));
}

export function appBySapCode(code: string): KnownApp | undefined {
  return KNOWN_APPS.find((a) => a.sapCode === code.toUpperCase());
}

/** The known app of a flatpak application ID or a snap name. */
export function appByPackage(kind: "flatpak" | "snap", pkg: string): KnownApp | undefined {
  return KNOWN_APPS.find((a) => a[kind]?.includes(pkg));
}

/** The known app of an executable name, with no folder and no `.exe`. */
export function appByExe(exe: string): KnownApp | undefined {
  const e = exe.replace(/\.exe$/i, "").toLowerCase();
  return KNOWN_APPS.find((a) => a.exes?.some((x) => x.toLowerCase() === e));
}

/** The routes of an app on an OS. An app instance needs macOS or Windows (section 6 of the research note). */
export function routesOn(app: KnownApp, platform: NodeJS.Platform, headless: boolean): ToolRoute[] {
  return app.routes.filter((r) => {
    if (r === "headless") return headless;
    if (r === "instance" || r === "computer") return platform === "darwin" || platform === "win32";
    return true;
  });
}

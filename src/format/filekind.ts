/**
 * The kind of a file, by the extension of its name. The intake picks the
 * folder under assets/ from it, and `cograph files` names each asset with it,
 * so the folders and the labels agree.
 */
export type FileKind = "font" | "image" | "video" | "sound" | "file";

const KINDS: Record<string, FileKind> = {};
for (const e of ["ttf", "otf", "woff", "woff2"]) KINDS[`.${e}`] = "font";
for (const e of ["png", "jpg", "jpeg", "webp", "gif", "svg", "psd", "tif", "tiff", "exr"]) KINDS[`.${e}`] = "image";
for (const e of ["mp4", "mov", "webm", "mkv", "m4v"]) KINDS[`.${e}`] = "video";
for (const e of ["wav", "mp3", "aif", "aiff", "flac", "ogg", "m4a"]) KINDS[`.${e}`] = "sound";

export function fileKind(name: string): FileKind {
  const m = /\.[^./]+$/.exec(name);
  return (m && KINDS[m[0].toLowerCase()]) || "file";
}

/** The folder under assets/ for each kind. */
export const ASSET_FOLDERS: Record<FileKind, string> = { font: "fonts", image: "images", video: "video", sound: "sound", file: "files" };

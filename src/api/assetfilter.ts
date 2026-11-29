/**
 * The quick filters of the asset store, and what a selection can do. This
 * module uses no DOM, so the tests can call it.
 */
import type { StoreAsset } from "./types.js";

export type Kind = "image" | "video" | "audio" | "text";
export type Filter = Kind | "unused";

/** The order of the filter buttons. */
export const FILTERS: Filter[] = ["image", "video", "audio", "text", "unused"];

const EXT: Record<Kind, RegExp> = {
  image: /\.(png|jpe?g|webp|gif|svg|avif|bmp|tiff?|heic|exr|psd)$/i,
  video: /\.(mp4|mov|webm|mkv|avi|m4v)$/i,
  audio: /\.(wav|mp3|aac|m4a|flac|ogg|opus|aiff?)$/i,
  text: /\.(txt|md|json|csv|tsv|srt|vtt|ya?ml|xml|html?|css|js|ts)$/i,
};

/** The kind of a file, from its MIME type and then from its extension. Null when it is none of the four. */
export function kindOf(a: Pick<StoreAsset, "name" | "mime">): Kind | null {
  const top = a.mime?.split("/")[0];
  if (top === "image" || top === "video" || top === "audio" || top === "text") return top;
  if (a.mime === "application/json") return "text";
  for (const k of ["image", "video", "audio", "text"] as const) if (EXT[k].test(a.name)) return k;
  return null;
}

/** A count of bytes, for a person to read. */
export function size(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function isUnused(a: Pick<StoreAsset, "branches">): boolean {
  return a.branches.length === 0;
}

export function matches(a: Pick<StoreAsset, "name" | "mime" | "branches">, f: Filter | null): boolean {
  if (f === null) return true;
  if (f === "unused") return isUnused(a);
  return kindOf(a) === f;
}

/** The filters that show at least one file, with the count of each. A filter that shows nothing gets no button. */
export function filterCounts(assets: Pick<StoreAsset, "name" | "mime" | "branches">[]): { filter: Filter; count: number }[] {
  return FILTERS
    .map((filter) => ({ filter, count: assets.filter((a) => matches(a, filter)).length }))
    .filter((x) => x.count > 0);
}

/** The selected files that cleanup can remove. The server keeps a file that main or a live branch uses. */
export function removable(assets: Pick<StoreAsset, "hash" | "branches">[], chosen: Set<string>): string[] {
  return assets.filter((a) => chosen.has(a.hash) && isUnused(a)).map((a) => a.hash);
}

/** The shortest start of a hash that picks a file, so that a typo does not pick many files. */
export const MIN_HASH = 6;

/** What `cograph assets` picks. Each part that is set must match; a hash matches by its start, with or without "sha256:". */
export interface AssetQuery {
  kind?: Kind;
  unused?: boolean;
  ext?: string;
  hashes?: string[];
}

export function pickAssets<A extends Pick<StoreAsset, "hash" | "name" | "mime" | "branches">>(assets: A[], q: AssetQuery): A[] {
  const ext = q.ext?.replace(/^\./, "").toLowerCase();
  const starts = q.hashes?.map((x) => (x.includes(":") ? x : `sha256:${x}`));
  return assets.filter((a) =>
    (!q.kind || kindOf(a) === q.kind) &&
    (!q.unused || isUnused(a)) &&
    (!ext || a.name.toLowerCase().endsWith(`.${ext}`)) &&
    (!starts?.length || starts.some((s) => a.hash.startsWith(s))));
}

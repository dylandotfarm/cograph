/**
 * The HTTP API of the server, from the browser. src/api/types.ts has the
 * JSON of each answer: give its type as the type argument, for example
 * get<Thread[]>(`/api/projects/${id}/threads`).
 */
import type { ApiErrorBody } from "../api/types.js";

let token: string | null = null;

export function setToken(t: string | null) {
  token = t;
  if (t) {
    localStorage.setItem("cograph_token", t);
    document.cookie = `cograph_token=${encodeURIComponent(t)}; path=/; SameSite=Strict`;
  } else {
    localStorage.removeItem("cograph_token");
    document.cookie = "cograph_token=; path=/; max-age=0";
  }
}

export function getToken(): string | null {
  return token;
}

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** The text of the error of an answer, or a text from its status. */
function errorOf(data: unknown, status: number): string {
  const error = typeof data === "object" && data !== null ? (data as Partial<ApiErrorBody>).error : undefined;
  return error ?? `HTTP ${status}`;
}

// The default type argument of api, get and post is any, because some
// modules of the client read an answer with no type argument. When each
// call names its type, change the default to unknown.
export async function api<T = any>(method: string, path: string, body?: unknown, as: string | null = token): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: { authorization: `Bearer ${as}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data: unknown;
  try { data = JSON.parse(text); } catch { data = text; }
  if (!res.ok) throw new ApiError(res.status, errorOf(data, res.status));
  return data as T;
}

export const get = <T = any>(p: string) => api<T>("GET", p);
export const post = <T = any>(p: string, b: unknown = {}) => api<T>("POST", p, b);

/** A URL for media, with the token, for an <img> or a download link. */
export function mediaUrl(path: string): string {
  return path + (path.includes("?") ? "&" : "?") + `token=${encodeURIComponent(token ?? "")}`;
}

/** Send a file as the body of a POST. The answer is of type T, for example Uploaded or SpaceItem. */
export async function upload<T = unknown>(path: string, file: File): Promise<T> {
  const res = await fetch(path, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/octet-stream" }, body: file });
  const data: unknown = await res.json();
  if (!res.ok) throw new ApiError(res.status, errorOf(data, res.status));
  return data as T;
}

export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

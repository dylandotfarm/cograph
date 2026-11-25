/**
 * The HTTP API of the server, from the browser. src/api/types.ts has a
 * schema for the JSON of each answer. Give the schema at each call, for
 * example get(`/api/projects/${id}/threads`, z.array(Thread)). The answer
 * has the type of the schema, and an answer that does not match it is an
 * ApiError.
 */
import * as z from "zod/mini";
import { checkAnswer } from "../api/check.js";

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
  const error = typeof data === "object" && data !== null && "error" in data ? data.error : undefined;
  return typeof error === "string" ? error : `HTTP ${status}`;
}

/** The data of an answer, as the schema reads it. A different answer is an ApiError. */
function read<S extends z.ZodMiniType>(schema: S, data: unknown, method: string, path: string, status: number): z.infer<S> {
  const r = checkAnswer(schema, data);
  if (!r.ok) throw new ApiError(status, `the answer to ${method} ${path} is not correct: ${r.problem}`);
  return r.data;
}

export async function api<S extends z.ZodMiniType>(method: string, path: string, schema: S, body?: unknown, as: string | null = token): Promise<z.infer<S>> {
  const res = await fetch(path, {
    method,
    headers: { authorization: `Bearer ${as}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data: unknown;
  try { data = JSON.parse(text); } catch { data = text; }
  if (!res.ok) throw new ApiError(res.status, errorOf(data, res.status));
  return read(schema, data, method, path, res.status);
}

export const get = <S extends z.ZodMiniType>(p: string, schema: S) => api("GET", p, schema);
export const post = <S extends z.ZodMiniType>(p: string, schema: S, b: unknown = {}) => api("POST", p, schema, b);

/** A URL for media, with the token, for an <img> or a download link. */
export function mediaUrl(path: string): string {
  return path + (path.includes("?") ? "&" : "?") + `token=${encodeURIComponent(token ?? "")}`;
}

/** Send a file as the body of a POST. The schema reads the answer, for example Uploaded or SpaceItem. */
export async function upload<S extends z.ZodMiniType>(path: string, file: File, schema: S): Promise<z.infer<S>> {
  const res = await fetch(path, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/octet-stream" }, body: file });
  const data: unknown = await res.json();
  if (!res.ok) throw new ApiError(res.status, errorOf(data, res.status));
  return read(schema, data, "POST", path, res.status);
}

export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

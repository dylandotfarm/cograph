/**
 * Helpers for the sessions of the Claude Agent SDK: the agents of the threads,
 * the reviewer, the fleet chat and the titles of threads.
 */
import { execFileSync } from "node:child_process";
import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { App } from "./app.js";

/** The content blocks of a user message. */
export type UserContent = Exclude<Extract<SDKUserMessage["message"], { role: "user" }>["content"], string>;
type ImageBlock = Extract<UserContent[number], { type: "image" }>;
type ImageMime = Extract<ImageBlock["source"], { type: "base64" }>["media_type"];

/** The claude command: the one in the config, the one on the PATH, or undefined for the bundled one. */
export function findClaude(app: App): string | undefined {
  if (app.config.claudePath) return app.config.claudePath;
  try {
    const p = execFileSync("which", ["claude"], { encoding: "utf8" }).trim();
    return p || undefined;
  } catch {
    return undefined;
  }
}

/** An image block from the bytes of a file. The caller gives an image type that the API accepts. */
export function imageBlock(mime: string, bytes: Buffer): ImageBlock {
  return { type: "image", source: { type: "base64", media_type: mime as ImageMime, data: bytes.toString("base64") } };
}

/** A field of the input of a tool call. */
export function inputField(input: unknown, key: string): unknown {
  return input !== null && typeof input === "object" ? (input as Record<string, unknown>)[key] : undefined;
}

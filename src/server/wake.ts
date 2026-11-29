/**
 * A wait of an agent that a message ends early.
 *
 * The Claude CLI gives a message to the model only when a tool call ends. An
 * agent that waits inside a tool call (`cograph wait`, or `cograph render`
 * while the render runs) would keep the message from the model until the
 * wait ends. So each wait of a thread also ends when a message to that thread
 * waits: the tool call ends, the CLI gives the message to the model, and the
 * agent can start the wait again.
 */
import type { IncomingMessage } from "node:http";
import type { App, HubEvent } from "./app.js";

/** What ended a wait: a message to the thread, the thing that the wait was for, or the time. */
export type WakeReason = "message" | "done" | "time";

/** The longest wait of one request. A longer wait is more requests, so a proxy does not close a request that is quiet too long. */
export const WAIT_MAX_MS = 25_000;

/** True when the event is a message to the thread that waits for the agent. */
export function isWaitingMessage(e: HubEvent, threadId: string): boolean {
  return e.type === "item" && e.threadId === threadId && e.item.kind === "user" && e.item.data.queued;
}

/**
 * Wait until a message to the thread waits, until `done` is true at an event
 * of the hub, or for `ms` (at most WAIT_MAX_MS). `waiting` is the count of
 * messages that wait now: when it is more than zero, the wait ends at once.
 */
export function waitInThread(app: App, req: IncomingMessage, o: { threadId: string; ms: number; waiting: number; done?: (e: HubEvent) => boolean }): Promise<WakeReason> {
  if (o.waiting > 0) return Promise.resolve("message");
  return new Promise<WakeReason>((resolve) => {
    let finished = false;
    const end = (why: WakeReason) => {
      if (finished) return;
      finished = true;
      off();
      clearTimeout(timer);
      resolve(why);
    };
    const off = app.hub.subscribe((e) => {
      if (isWaitingMessage(e, o.threadId)) end("message");
      else if (o.done?.(e)) end("done");
    });
    const timer = setTimeout(() => end("time"), Math.max(0, Math.min(o.ms, WAIT_MAX_MS)));
    req.on("close", () => end("time"));
  });
}

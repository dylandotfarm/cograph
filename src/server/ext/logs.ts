/**
 * The log of each extension: the errors of its panels in the browsers of
 * people, the lines that its panels log, and the output of its actions. The
 * agent that builds an extension reads it with `cograph ext logs`, so it sees
 * what went wrong without a person to copy the error.
 *
 * The log is in memory, and keeps the last lines of each extension.
 */
import type { ExtLogLine } from "../../api/extensions.js";
import { now } from "../db.js";

const MAX_LINES = 200;
const MAX_TEXT = 4000;

/** The lines of each extension, by name. A project extension in main and in a thread share one log. */
const logs = new Map<string, ExtLogLine[]>();

/** The place of an extension, as far as its log needs it. */
interface Where {
  key: string;
  name: string;
  projectId: string | null;
}

/** The name of the log of an extension: its key, or for a project extension the project and the name. */
function logName(w: Where): string {
  return w.projectId ? `p.${w.projectId}.${w.name}` : w.key;
}

export function addLog(w: Where, line: Omit<ExtLogLine, "at">) {
  const name = logName(w);
  const list = logs.get(name) ?? [];
  list.push({ ...line, text: line.text.slice(0, MAX_TEXT), at: now() });
  if (list.length > MAX_LINES) list.splice(0, list.length - MAX_LINES);
  logs.set(name, list);
}

export function readLog(w: Where, last = 50): ExtLogLine[] {
  return (logs.get(logName(w)) ?? []).slice(-last);
}

export function clearLog(w: Where) {
  logs.delete(logName(w));
}

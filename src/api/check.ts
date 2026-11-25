/**
 * Check an answer of the API against its schema. The browser and the command
 * line both use this module, so it imports nothing from Node.
 */
import * as z from "zod/mini";

/** The data that the schema reads from an answer, or the text of the first problem. */
export type Checked<S extends z.ZodMiniType> = { ok: true; data: z.infer<S> } | { ok: false; problem: string };

/** The words for one problem of zod, for example "at render.status: the value is not correct". */
function describe(issue: z.core.$ZodIssue): string {
  const at = issue.path.length ? `at ${issue.path.map(String).join(".")}: ` : "";
  if (issue.code === "invalid_type") return `${at}expected ${issue.expected}`;
  if (issue.code === "invalid_value") return `${at}expected ${issue.values.map((v) => JSON.stringify(v)).join(" or ")}`;
  if (issue.code === "invalid_union") return `${at}the value matches no form`;
  return `${at}the value is not correct`;
}

/** Read an answer with its schema. A field that the schema does not name is removed. */
export function checkAnswer<S extends z.ZodMiniType>(schema: S, data: unknown): Checked<S> {
  const r = schema.safeParse(data);
  if (r.success) return { ok: true, data: r.data };
  const [first] = r.error.issues;
  const more = r.error.issues.length > 1 ? ` (and ${r.error.issues.length - 1} more)` : "";
  return { ok: false, problem: (first ? describe(first) : "the value is not correct") + more };
}

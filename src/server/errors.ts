/**
 * The text of an error, for a log line or an answer: its message, or the
 * value itself when it has no message.
 */
export function errorMessage(e: unknown): string {
  const message = e !== null && typeof e === "object" && "message" in e ? e.message : undefined;
  return String(message ?? e);
}

/** The HTTP status that an error carries, if it carries one. */
export function errorStatus(e: unknown): number | undefined {
  const status = e !== null && typeof e === "object" && "status" in e ? e.status : undefined;
  return typeof status === "number" ? status : undefined;
}

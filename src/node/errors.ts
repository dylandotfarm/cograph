/** The message of a thrown value. A value that is not an Error becomes a string. */
export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

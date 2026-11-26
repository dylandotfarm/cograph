/**
 * The reason of the change that imports a file. The server writes it, and the
 * chat and the summaries read the name and the path back from it. Both sides
 * use this module, so that the format cannot change on one side only.
 */

/** The reason of an import, for example "dylan added ref.png to the project as assets/images/ref.png". */
export function importReason(who: string, name: string, path: string): string {
  return `${who} added ${name} to the project as ${path}`;
}

/** The name of the file and its path in the project, from the reason of an import. A name or a path can contain spaces. */
export function parseImportReason(reason: string): { name: string; path: string } | null {
  const m = /^.*? added (.+) to the project as (.+)$/s.exec(reason);
  return m ? { name: m[1], path: m[2] } : null;
}

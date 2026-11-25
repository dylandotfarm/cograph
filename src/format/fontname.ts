/**
 * The family names inside a TrueType or OpenType font file.
 *
 * A text layer names a font by its family ("DejaVu Sans"), and the file name
 * often differs ("DejaVuSans.ttf"). The browser and the renderer register a
 * font under the names in its `name` table too, so both names find it. The
 * code reads only the table directory, the `name` table and the `OS/2` table. A WOFF2 file or a
 * font collection gives no names.
 */

export interface FontInfo {
  /** The typographic family (name ID 16) and the family (name ID 1), without repeats. */
  families: string[];
  /** The weight from the OS/2 table, 100 to 900. */
  weight: number;
  italic: boolean;
}

/** The family names, the weight and the style of a font file. A file that is not TrueType or OpenType gives no families. */
export function fontInfo(bytes: Uint8Array): FontInfo {
  const none: FontInfo = { families: [], weight: 400, italic: false };
  try {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const tag = v.getUint32(0);
    // 0x00010000 is TrueType, "OTTO" is OpenType with CFF outlines, "true" is old Apple TrueType.
    if (tag !== 0x00010000 && tag !== 0x4f54544f && tag !== 0x74727565) return none;
    const tables = v.getUint16(4);
    let name = -1, os2 = -1;
    for (let i = 0; i < tables; i++) {
      const rec = 12 + i * 16;
      if (v.getUint32(rec) === 0x6e616d65) name = v.getUint32(rec + 8); // "name"
      if (v.getUint32(rec) === 0x4f532f32) os2 = v.getUint32(rec + 8); // "OS/2"
    }
    if (name < 0) return none;
    // usWeightClass is at byte 4 of OS/2; bit 0 of fsSelection (byte 62) is italic.
    const weight = os2 >= 0 ? Math.min(900, Math.max(100, v.getUint16(os2 + 4) || 400)) : 400;
    const italic = os2 >= 0 ? (v.getUint16(os2 + 62) & 1) === 1 : false;
    const count = v.getUint16(name + 2), strings = name + v.getUint16(name + 4);
    const found = new Map<number, string>();
    for (let i = 0; i < count; i++) {
      const rec = name + 6 + i * 12;
      const platform = v.getUint16(rec), encoding = v.getUint16(rec + 2), language = v.getUint16(rec + 4);
      const id = v.getUint16(rec + 6), length = v.getUint16(rec + 8), offset = v.getUint16(rec + 10);
      if (id !== 1 && id !== 16) continue;
      const at = strings + offset;
      let text = "";
      if (platform === 3 || platform === 0) {
        // Windows and Unicode platforms: UTF-16 big-endian. Prefer English (0x409) on Windows.
        if (platform === 3 && language !== 0x409 && found.has(id)) continue;
        for (let k = 0; k + 1 < length; k += 2) text += String.fromCharCode(v.getUint16(at + k));
      } else if (platform === 1 && encoding === 0) {
        if (found.has(id)) continue;
        for (let k = 0; k < length; k++) text += String.fromCharCode(v.getUint8(at + k));
      } else continue;
      if (text.trim()) found.set(id, text.trim());
    }
    return { families: [...new Set([found.get(16), found.get(1)].filter((x): x is string => !!x))], weight, italic };
  } catch {
    return none;
  }
}

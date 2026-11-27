/** Keeps a display name only: no path, no control characters, at most 200 characters. */
export function cleanFileName(header: string | undefined): string | null {
  if (!header) return null;
  let name = header;
  try {
    name = decodeURIComponent(header);
  } catch {
    /* keep the raw header */
  }
  const printable = [...name].filter((ch) => ch.charCodeAt(0) >= 0x20 && ch.charCodeAt(0) !== 0x7f).join("");
  const base = printable.split(/[\\/]/).pop()?.trim() ?? "";
  return base ? base.slice(0, 200) : null;
}

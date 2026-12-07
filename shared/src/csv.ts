/**
 * One quoted CSV cell. Quotes are doubled, objects are written as JSON, dates as ISO text,
 * and text starting with = + - @ tab or CR gets a leading ' so spreadsheets do not run it.
 * @param value Cell value; null and undefined become an empty cell.
 */
export function csvCell(value: unknown): string {
  const text =
    value == null
      ? ""
      : value instanceof Date
        ? value.toISOString()
        : typeof value === "object"
          ? JSON.stringify(value)
          : String(value);
  const guard =
    typeof value === "string" && /^[=+@\-\t\r]/.test(text) ? "'" : "";
  return `"${guard}${text.replace(/"/g, '""')}"`;
}

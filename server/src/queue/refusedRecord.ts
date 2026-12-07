/** PostgreSQL data (22) or integrity (23) errors: retrying the same record cannot succeed. */
export function refusedRecord(error: unknown): boolean {
  const code = ((error as { cause?: { code?: unknown } }).cause?.code ??
    (error as { code?: unknown }).code) as unknown;
  return typeof code === "string" && /^2[23]/.test(code);
}

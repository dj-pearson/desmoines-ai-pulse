const MISSING_FUNCTION_CODES = new Set(["PGRST202", "42883"]);

/**
 * PostgREST's "no such function" (PGRST202) or Postgres's (42883): the page
 * deployed ahead of its migration. Different from a failed request, which is
 * worth telling the visitor about.
 */
export function isMissingFunctionError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && MISSING_FUNCTION_CODES.has(code);
}

export interface FunctionFailure {
  message: string;
  code?: string;
  manageUrl?: string;
}

/**
 * The server's own words for a failed edge-function call. supabase-js reports
 * any non-2xx as "Edge Function returned a non-2xx status code" and keeps the
 * response on `error.context`; the body carries the message worth showing and,
 * for BILLING_TEARDOWN_FAILED, where the subscription is managed.
 */
export async function readFunctionFailure(error: unknown, fallback: string): Promise<FunctionFailure> {
  const ctx = (error as { context?: Response } | null)?.context;
  if (ctx && typeof ctx.json === "function") {
    const body = (await ctx.json().catch(() => null)) as
      | { error?: string; code?: string; manage_subscription_url?: string }
      | null;
    if (body?.error) {
      return { message: body.error, code: body.code, manageUrl: body.manage_subscription_url };
    }
  }
  return { message: error instanceof Error && error.message ? error.message : fallback };
}

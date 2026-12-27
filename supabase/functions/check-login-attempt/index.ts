/**
 * Check Login Attempt — Server-side account lockout enforcement
 *
 * Validates whether a login attempt should be allowed based on server-side
 * failed attempt tracking. Syncs lockout state across all client devices.
 *
 * Called by iOS/Android/web clients BEFORE attempting Supabase auth.
 *
 * Endpoints:
 *   POST /check-login-attempt
 *     Body: { email: string, action: "check" | "record_failure" | "record_success",
 *             accessToken?: string }
 *     Returns: { allowed: boolean, lockoutSeconds?: number, attemptsRemaining?: number,
 *                scope?: "account" | "network", message?: string }
 *
 * The limits and the countdown are in _shared/loginThrottle.ts.
 *
 * WEB-SEC-027 — THE CALLER USED TO DECIDE WHO GETS LOCKED OUT.
 *
 * Every action here is reachable with nothing but the anon key, and two of them
 * were trusted:
 *
 *   record_failure  inserted a row for ANY address. The email-keyed lock fired
 *                   at 10 failures from anywhere, so ten POSTs locked a chosen
 *                   victim out of sign-in for fifteen minutes, repeatable for
 *                   as long as the attacker cared to keep going.
 *   record_success  deleted EVERY row for an address. A brute-forcer sent one
 *                   between batches and was never locked at all.
 *
 * Both are closed, in the only ways that survive an attacker who simply lies:
 *
 *   * The email-keyed lock is GONE. A lock that any stranger can trigger
 *     against a third party is a denial-of-service tool, and it was never a
 *     defence: an attacker guessing passwords has no reason to report their own
 *     failures. What remains is keyed on the IP, or on the address AND the IP.
 *     The IP comes from cf-connecting-ip on the request rather than from the
 *     body, so a caller can only ever throttle their own connection.
 *   * record_success now demands PROOF: an access token, verified against
 *     GoTrue, whose address matches the one being cleared. Without it the call
 *     is accepted and changes nothing, so an old client cannot break and a
 *     forged reset cannot work.
 *
 * WHAT THIS IS AND IS NOT. This is defence in depth over one source address. It
 * is not the primary control and cannot be: any throttle that depends on a
 * client volunteering its own failures is opt-in for the one party that would
 * never opt in. The controls that actually bound credential stuffing here are
 * GoTrue's own rate limits on /token, which no client can decline, and bot
 * protection on the sign-in form (WEB-SEC-029, still open).
 *
 * BACKWARD COMPATIBILITY: the request shape, the response shape and the 200
 * status are unchanged for all three actions, so any shipped binary keeps
 * working. record_failure still records. record_success is accepted and, absent
 * proof, does nothing.
 */

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { handleCors, getCorsHeaders } from '../_shared/cors.ts';
import { checkRateLimit } from '../_shared/rateLimit.ts';
import { renderEmail } from '../_shared/emailLayout.ts';
import { sendEmail } from '../_shared/email.ts';
import {
  ACCOUNT_MAX_ATTEMPTS,
  decideLockout,
  IP_MAX_ATTEMPTS,
  LOCKOUT_WINDOW_MS,
  type LockoutDecision,
  type LoginAttempt,
} from '../_shared/loginThrottle.ts';
import { serviceKey } from '../_shared/supabaseKeys.ts';

// The denominator of `attemptsRemaining`, which shipped clients display. It
// gates nothing (WEB-SEC-027).
const EMAIL_MAX_ATTEMPTS = 10;

/** At most one lockout email per address in this long. */
const LOCKOUT_EMAIL_GAP_MS = 24 * 60 * 60 * 1000;

Deno.serve(async (req) => {
  // Handle CORS preflight
  const corsResponse = handleCors(req);
  if (corsResponse) return corsResponse;

  const origin = req.headers.get('origin') || undefined;
  const corsHeaders = getCorsHeaders(origin);

  // Rate limit this endpoint itself. A failed sign-in makes up to three calls
  // (check, record_failure, and the page's own check for the countdown), so 30
  // was used up by ten failures: a shared network then stopped being counted
  // long before the network rule's 30.
  const rateLimit = checkRateLimit(req, {
    max: 4 * IP_MAX_ATTEMPTS,
    message: 'Too many lockout check requests.',
  });
  if (!rateLimit.success && rateLimit.response) {
    return rateLimit.response;
  }

  if (req.method !== 'POST') {
    return new Response(
      JSON.stringify({ error: 'Method not allowed' }),
      { status: 405, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  }

  try {
    const { email, action, accessToken } = await req.json();

    if (!email || typeof email !== 'string') {
      return new Response(
        JSON.stringify({ error: 'Email is required' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
      );
    }

    if (!['check', 'record_failure', 'record_success'].includes(action)) {
      return new Response(
        JSON.stringify({ error: 'Invalid action. Use: check, record_failure, record_success' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
      );
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const serviceRoleKey = serviceKey();
    const supabase = createClient(supabaseUrl, serviceRoleKey);

    // Normalize email for consistent lookups
    const normalizedEmail = email.trim().toLowerCase();
    const clientInfo = req.headers.get('x-client-info') || 'unknown';
    // Trusted client IP: CF first, never the spoofable leftmost XFF.
    const clientIp =
      req.headers.get('cf-connecting-ip') ||
      req.headers.get('x-real-ip') ||
      req.headers.get('x-forwarded-for')?.split(',').pop()?.trim() ||
      'unknown';

    if (action === 'record_success') {
      // WEB-SEC-027. This used to clear every row for the address on the
      // caller's say-so, which is a reset button for the brute-forcer it was
      // meant to catch. Clearing now requires a session that only a correct
      // password produces, and it clears this IP's rows rather than the
      // address's, so one user signing in cannot lift a lock somewhere else.
      const proved = await provesLogin(supabase, accessToken, normalizedEmail);

      if (proved) {
        let clear = supabase.from('login_attempts').delete().eq('email', normalizedEmail);
        if (clientIp !== 'unknown') clear = clear.eq('client_ip', clientIp);
        await clear;
      } else if (accessToken) {
        // A token that does not check out is worth a line in the log: the
        // no-token case is just an old client, this one is someone trying.
        console.warn('[check-login-attempt] record_success rejected: token did not match', {
          clientIp,
        });
      }

      // Always 200 with the same shape, proved or not, so no caller can tell
      // the difference and no old client breaks.
      return new Response(
        JSON.stringify({ allowed: true, attemptsRemaining: EMAIL_MAX_ATTEMPTS }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
      );
    }

    if (action === 'record_failure') {
      await supabase.from('login_attempts').insert({
        email: normalizedEmail,
        client_info: clientInfo,
        client_ip: clientIp,
        attempted_at: new Date().toISOString(),
      });
    }

    // The email-keyed rows feed attemptsRemaining; only the IP-keyed ones lock.
    const now = Date.now();
    const windowStart = new Date(now - LOCKOUT_WINDOW_MS).toISOString();

    const [emailRes, ipRes] = await Promise.all([
      supabase
        .from('login_attempts')
        .select('attempted_at')
        .eq('email', normalizedEmail)
        .gte('attempted_at', windowStart)
        .order('attempted_at', { ascending: false }),
      clientIp !== 'unknown'
        ? supabase
            .from('login_attempts')
            .select('email, attempted_at')
            .eq('client_ip', clientIp)
            .gte('attempted_at', windowStart)
            .order('attempted_at', { ascending: false })
        : Promise.resolve({ data: [] as LoginAttempt[], error: null }),
    ]);

    if (emailRes.error || ipRes.error) {
      console.error('Failed to query login attempts:', emailRes.error ?? ipRes.error);
      // FAIL OPEN — never block the product on a lockout-DB outage.
      return new Response(
        JSON.stringify({ allowed: true, attemptsRemaining: EMAIL_MAX_ATTEMPTS }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
      );
    }

    const emailCount = (emailRes.data ?? []).length;
    const decision = decideLockout((ipRes.data ?? []) as LoginAttempt[], normalizedEmail, now);

    if (decision.scope) {
      // Side effects only on the failure that just crossed a limit, so we don't
      // spam logs or email on every attempt.
      const crossedAccount = action === 'record_failure' && decision.accountCount === ACCOUNT_MAX_ATTEMPTS;
      const crossedNetwork = action === 'record_failure' && decision.ipCount === IP_MAX_ATTEMPTS;
      if (crossedAccount || crossedNetwork) {
        await onLockout(supabase, {
          email: normalizedEmail,
          clientIp,
          clientInfo,
          decision,
          emailCount,
          notifyOwner: crossedAccount,
        });
      }

      // Non-enumerating: the same whether or not the account exists. `scope`
      // says only which count the caller's own connection ran up.
      return new Response(
        JSON.stringify({
          allowed: false,
          lockoutSeconds: decision.lockoutSeconds,
          attemptsRemaining: 0,
          scope: decision.scope,
          message: `Too many sign-in attempts. Please try again in ${Math.ceil(decision.lockoutSeconds / 60)} minute(s).`,
        }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
      );
    }

    const attemptsRemaining = Math.max(0, EMAIL_MAX_ATTEMPTS - emailCount);

    return new Response(
      JSON.stringify({ allowed: true, attemptsRemaining }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );

  } catch (error) {
    console.error('check-login-attempt error:', error);
    // Fail open
    return new Response(
      JSON.stringify({ allowed: true }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  }
});

/**
 * Does this caller hold a session that only the correct password could have
 * produced, for the address they are asking to clear?
 *
 * WEB-SEC-027. `getUser(token)` is a verified read against GoTrue, so a forged
 * or expired token fails here. The address comparison matters as much as the
 * signature: without it, any signed-in account could clear the lockout on
 * somebody else's.
 *
 * Never throws. An unreachable GoTrue means "not proved", which leaves the
 * counter where it is -- the safe direction for a lock.
 */
// deno-lint-ignore no-explicit-any
async function provesLogin(supabase: any, accessToken: unknown, email: string): Promise<boolean> {
  if (typeof accessToken !== 'string' || accessToken.length === 0) return false;
  try {
    const { data, error } = await supabase.auth.getUser(accessToken);
    if (error || !data?.user?.email) return false;
    return String(data.user.email).trim().toLowerCase() === email;
  } catch (err) {
    console.error('[check-login-attempt] token verification failed:', err);
    return false;
  }
}

/**
 * Side effects when a limit is first crossed:
 *  - immutable security_audit_logs row,
 *  - an email to the account owner when it was the account rule (only when a
 *    profile exists for the address, and at most once a day: any stranger can
 *    cause one, so it must not be a way to fill somebody's inbox).
 * All steps are best-effort and never throw.
 */
// deno-lint-ignore no-explicit-any
async function onLockout(supabase: any, ctx: {
  email: string;
  clientIp: string;
  clientInfo: string;
  decision: LockoutDecision;
  emailCount: number;
  notifyOwner: boolean;
}): Promise<void> {
  // 1) Audit log
  try {
    // 'account_lockout' is not a value event_type's CHECK allows, so every
    // lockout row was refused and the error dropped. `action` tells them apart.
    const { error } = await supabase.from('security_audit_logs').insert({
      event_type: 'auth_failure',
      identifier: ctx.email,
      action: 'login_lockout',
      resource: 'login_attempts',
      severity: 'medium',
      ip_address: ctx.clientIp === 'unknown' ? null : ctx.clientIp,
      details: {
        scope: ctx.decision.scope,
        email_failures: ctx.emailCount,
        account_failures: ctx.decision.accountCount,
        ip_failures: ctx.decision.ipCount,
        client_info: ctx.clientInfo,
      },
    });
    if (error) throw error;
  } catch (err) {
    console.error('[check-login-attempt] audit insert failed:', err);
  }

  // 2) Notification email. A network lockout has no single owner to notify.
  if (!ctx.notifyOwner) return;
  try {
    const { data: recent, error: recentError } = await supabase
      .from('email_log')
      .select('id')
      .eq('template', 'account_lockout')
      .eq('to_email', ctx.email)
      .gte('created_at', new Date(Date.now() - LOCKOUT_EMAIL_GAP_MS).toISOString())
      .limit(1);
    if (recentError) throw recentError;
    if ((recent ?? []).length > 0) return;

    const { data: profile } = await supabase
      .from('profiles')
      .select('email')
      .eq('email', ctx.email)
      .maybeSingle();
    const recipient = profile?.email;
    if (!recipient) return; // no account -> send nothing (non-enumeration)

    const bodyHtml =
      `<h1>Unusual sign-in activity</h1>` +
      `<p>Someone tried to sign in to your Des Moines Insider account several times with the wrong password. We've paused sign-in from their connection for up to 15 minutes. You can still sign in from anywhere else.</p>` +
      `<p><strong>If this was you</strong>, wait and try again, or reset your password.</p>` +
      `<p><strong>If this wasn't you</strong>, reset your password and turn on two-step sign-in.</p>`;
    const bodyText =
      `Unusual sign-in activity\n\n` +
      `Someone tried to sign in to your Des Moines Insider account several times with the wrong password. We've paused sign-in from their connection for up to 15 minutes. You can still sign in from anywhere else.\n\n` +
      `If this was you, wait and try again, or reset your password. If it wasn't, reset your password and turn on two-step sign-in.`;

    const rendered = renderEmail({
      bodyHtml,
      bodyText,
      category: 'transactional',
      recipient: { email: recipient },
    });

    await sendEmail(
      {
        to: recipient,
        from: 'Des Moines Insider Security <security@desmoinesinsider.com>',
        subject: 'Unusual sign-in activity on your account',
        html: rendered.html,
        text: rendered.text,
        category: 'transactional',
        template: 'account_lockout',
      },
      { supabase },
    );
  } catch (err) {
    console.error('[check-login-attempt] lockout email failed:', err);
  }
}

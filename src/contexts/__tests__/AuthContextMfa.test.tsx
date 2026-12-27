import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, act, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';

/**
 * WEB-BE-032 — the MFA gate must fail CLOSED.
 *
 * `const { data: mfaData } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel()`
 * discarded its error. On failure `mfaData` is undefined, so both assurance
 * levels are undefined, the `aal1 && aal2` condition is false, the entire MFA
 * block is skipped, and login falls through to success — a transient error
 * silently bypassed the second factor.
 *
 * That branch is the ONLY enforcement: no RLS policy references aal2, so there
 * is no server-side backstop to catch it.
 *
 * The third case below is as important as the first two: a user with no second
 * factor must still be able to sign in when the assurance check fails, or the
 * fix trades a security hole for a lockout.
 */

const makeSession = (userId = 'u1') => ({
  access_token: 't1',
  expires_at: 1_700_000_000,
  user: { id: userId, email: `${userId}@b.com` },
});

// vi.mock is hoisted above module scope, so anything its factory references has
// to be created inside vi.hoisted rather than as a plain const.
const { mfa, signOut, roleReads } = vi.hoisted(() => ({
  roleReads: vi.fn(),
  mfa: {
    getAuthenticatorAssuranceLevel: vi.fn(),
    listFactors: vi.fn(),
  },
  signOut: vi.fn(async () => ({ error: null })),
}));

vi.mock('@/integrations/supabase/client', () => {
  const fromChain: Record<string, unknown> = {};
  fromChain.select = () => fromChain;
  fromChain.eq = () => fromChain;
  fromChain.order = () => fromChain;
  fromChain.limit = () => fromChain;
  fromChain.maybeSingle = async () => ({ data: null, error: null });
  // user_roles is read by awaiting the chain itself.
  fromChain.then = (ok: (v: unknown) => unknown) => {
    roleReads();
    return Promise.resolve({ data: [{ role: 'admin' }], error: null }).then(ok);
  };
  return {
  supabase: {
    auth: {
      getSession: vi.fn(async () => ({ data: { session: null }, error: null })),
      onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
      signInWithPassword: vi.fn(async () => ({
        data: { session: makeSession(), user: makeSession().user },
        error: null,
      })),
      signOut,
      mfa,
    },
    from: () => fromChain,
    functions: { invoke: vi.fn(async () => ({ data: null, error: null })) },
  },
  };
});

vi.mock('@/lib/safeStorage', () => ({
  storage: { get: () => null, set: () => undefined, remove: () => undefined },
  // The role cache (WEB-PERF-051). Always a miss here.
  sessionStore: {
    get: () => null,
    set: () => undefined,
    remove: () => undefined,
    getString: () => null,
    setString: () => undefined,
  },
}));

import { supabase as supabaseMock } from '@/integrations/supabase/client';
import { AuthProvider, useAuth } from '../AuthContext';
import { ProtectedRoute } from '@/components/ProtectedRoute';

type LoginResult = { success: boolean; requiresMFA?: boolean; error?: string };
let doLogin: (email: string, password: string) => Promise<LoginResult>;

let flags: {
  isAuthenticated: boolean;
  requiresMFA: boolean;
  user: { id: string } | null;
  session: unknown;
  isAdmin: boolean;
  isAdminLoading: boolean;
  isLoading: boolean;
  isPasswordRecovery: boolean;
};
let renders = 0;

function Probe() {
  const auth = useAuth() as unknown as typeof flags & { login: typeof doLogin };
  doLogin = auth.login;
  flags = auth;
  renders++;
  return null;
}

async function mount() {
  await act(async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AuthProvider>
        <Probe />
      </AuthProvider>
        </QueryClientProvider>,
    );
  });
}

describe('MFA gate fails closed (WEB-BE-032)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    signOut.mockResolvedValue({ error: null });
  });

  it('refuses sign-in when neither MFA read succeeds', async () => {
    mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({
      data: null,
      error: { message: 'network' },
    });
    mfa.listFactors.mockResolvedValue({ data: null, error: { message: 'network' } });

    await mount();
    const res = await doLogin('a@b.com', 'pw');

    // The pre-fix behaviour returned { success: true } here.
    expect(res.success).toBe(false);
    expect(signOut).toHaveBeenCalled();
  });

  it('requires MFA when the level is unreadable but a verified factor exists', async () => {
    mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({
      data: null,
      error: { message: 'network' },
    });
    mfa.listFactors.mockResolvedValue({
      data: { totp: [{ id: 'f1', status: 'verified' }] },
      error: null,
    });

    await mount();
    const res = await doLogin('a@b.com', 'pw');

    expect(res.success).toBe(false);
    expect(res.requiresMFA).toBe(true);
  });

  it('still lets a user without any factor sign in when the level is unreadable', async () => {
    // Guards the other direction: the fix must not lock out the 100% of accounts
    // that have no second factor.
    mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({
      data: null,
      error: { message: 'network' },
    });
    mfa.listFactors.mockResolvedValue({ data: { totp: [] }, error: null });

    await mount();
    const res = await doLogin('a@b.com', 'pw');

    expect(res.success).toBe(true);
    expect(res.requiresMFA).toBeFalsy();
  });
});

/**
 * WEB-SEC-026 — the aal1 session must not read as signed in.
 *
 * `signInWithPassword` stores a real session before any second factor is asked
 * for, so SIGNED_IN fires and every listener sees an ordinary sign-in. Auth.tsx
 * navigates on `isAuthenticated`, so the page unmounted before
 * MFAVerificationDialog could open and the admin dashboard was reachable on a
 * password alone.
 *
 * These drive the auth-state callback directly, because the defect is in
 * handleAuthChange rather than in login().
 */
describe('an aal1 session with a pending factor is not authenticated (WEB-SEC-026)', () => {
  const session = makeSession();

  /** Fire an auth event through the callback AuthProvider registered. */
  async function emit(event: string) {
    const onChange = supabaseMock.auth.onAuthStateChange as unknown as {
      mock: { calls: Array<[(e: string, s: unknown) => void]> };
    };
    const cb = onChange.mock.calls[onChange.mock.calls.length - 1][0];
    await act(async () => {
      await cb(event, session);
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    signOut.mockResolvedValue({ error: null });
  });

  it('holds back a session that still owes a second factor', async () => {
    mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: 'aal1', nextLevel: 'aal2' },
      error: null,
    });

    await mount();
    await emit('SIGNED_IN');

    // Pre-fix this was true, which is what let Auth.tsx redirect to /admin.
    expect(flags.isAuthenticated).toBe(false);
    expect(flags.requiresMFA).toBe(true);
  });

  it('admits the same session once it reaches aal2', async () => {
    mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: 'aal2', nextLevel: 'aal2' },
      error: null,
    });

    await mount();
    await emit('SIGNED_IN');

    expect(flags.isAuthenticated).toBe(true);
    expect(flags.requiresMFA).toBe(false);
  });

  it('does not hold back a user who has no second factor', async () => {
    // The lockout guard. For an account with nothing enrolled GoTrue reports
    // both levels as aal1, and that user must sign in exactly as before.
    mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: 'aal1', nextLevel: 'aal1' },
      error: null,
    });

    await mount();
    await emit('SIGNED_IN');

    expect(flags.isAuthenticated).toBe(true);
    expect(flags.requiresMFA).toBe(false);
  });

  it('does not lock anyone out when the assurance level cannot be read', async () => {
    // handleAuthChange runs on every auth event, including token refreshes, so
    // failing closed here would sign people out on a transient error. The
    // fail-closed decision lives in login() and in the edge-function gate,
    // where refusing costs one action rather than every session.
    mfa.getAuthenticatorAssuranceLevel.mockRejectedValue(new Error('offline'));

    await mount();
    await emit('SIGNED_IN');

    expect(flags.isAuthenticated).toBe(true);
  });
});

/**
 * The branches that skipped the check above: a tab-focus re-emit for a user
 * already resolved, a reload (getSession), and a recovery link. Each set
 * isAuthenticated from the mere existence of a session, so a stolen password
 * plus a reload opened the account.
 */
describe('no path admits an aal1 session that owes a code', () => {
  const session = makeSession();
  const PENDING = { data: { currentLevel: 'aal1', nextLevel: 'aal2' }, error: null };
  const VERIFIED = { data: { currentLevel: 'aal2', nextLevel: 'aal2' }, error: null };
  const NO_FACTOR = { data: { currentLevel: 'aal1', nextLevel: 'aal1' }, error: null };

  async function emit(event: string, next: unknown = session) {
    const onChange = supabaseMock.auth.onAuthStateChange as unknown as {
      mock: { calls: Array<[(e: string, s: unknown) => void]> };
    };
    const cb = onChange.mock.calls[onChange.mock.calls.length - 1][0];
    await act(async () => {
      await cb(event, next);
      await Promise.resolve();
    });
  }
  const reloadWith = (value: unknown) =>
    vi.mocked(supabaseMock.auth.getSession).mockResolvedValueOnce({ data: { session: value }, error: null } as never);

  function expectHeldBack() {
    expect(flags.isAuthenticated).toBe(false);
    expect(flags.requiresMFA).toBe(true);
    expect(flags.user).toBeNull();
    expect(flags.session).toBeNull();
    expect(flags.isAdmin).toBe(false);
    expect(flags.isLoading).toBe(false);
    expect(flags.isAdminLoading).toBe(false);
  }

  beforeEach(() => {
    vi.clearAllMocks();
    signOut.mockResolvedValue({ error: null });
  });

  it('a second SIGNED_IN at aal1 (tab focus) stays held back, with no role read', async () => {
    mfa.getAuthenticatorAssuranceLevel.mockResolvedValue(PENDING);
    await mount();
    await emit('SIGNED_IN');
    await emit('SIGNED_IN');
    expectHeldBack();
    expect(roleReads).not.toHaveBeenCalled();
  });

  it('a reload at aal1 stays held back', async () => {
    mfa.getAuthenticatorAssuranceLevel.mockResolvedValue(PENDING);
    reloadWith(session);
    await mount();
    expectHeldBack();
    await emit('INITIAL_SESSION');
    expectHeldBack();
    expect(roleReads).not.toHaveBeenCalled();
  });

  it('a recovery link for an account with a factor owes the code and is still a recovery', async () => {
    mfa.getAuthenticatorAssuranceLevel.mockResolvedValue(PENDING);
    await mount();
    await emit('PASSWORD_RECOVERY');
    expectHeldBack();
    expect(flags.isPasswordRecovery).toBe(true);
    await emit('SIGNED_IN');
    expect(flags.isPasswordRecovery).toBe(true);
  });

  it('an accepted code signs in, keeps the recovery, and resolves the role', async () => {
    mfa.getAuthenticatorAssuranceLevel.mockResolvedValue(PENDING);
    await mount();
    await emit('PASSWORD_RECOVERY');
    mfa.getAuthenticatorAssuranceLevel.mockResolvedValue(VERIFIED);
    await emit('MFA_CHALLENGE_VERIFIED', { ...session, access_token: 't2' });
    expect(flags.isAuthenticated).toBe(true);
    expect(flags.requiresMFA).toBe(false);
    expect(flags.user?.id).toBe('u1');
    expect(flags.isPasswordRecovery).toBe(true);
    expect(flags.isAdmin).toBe(true);
  });

  it('a resolved session that comes back owing a code is held back again', async () => {
    mfa.getAuthenticatorAssuranceLevel.mockResolvedValue(NO_FACTOR);
    await mount();
    await emit('SIGNED_IN');
    expect(flags.isAuthenticated).toBe(true);
    mfa.getAuthenticatorAssuranceLevel.mockResolvedValue(PENDING);
    await emit('SIGNED_IN');
    expectHeldBack();
  });

  it('a sign-out during the level read is not undone by it', async () => {
    let answer: (v: unknown) => void = () => undefined;
    mfa.getAuthenticatorAssuranceLevel.mockReturnValue(new Promise((r) => { answer = r; }));
    await mount();
    await emitWithoutWaiting('SIGNED_IN');
    await emit('SIGNED_OUT', null);
    await act(async () => { answer(NO_FACTOR); });
    expect(flags.user).toBeNull();
    expect(flags.isAuthenticated).toBe(false);
  });

  async function emitWithoutWaiting(event: string) {
    const onChange = supabaseMock.auth.onAuthStateChange as unknown as {
      mock: { calls: Array<[(e: string, s: unknown) => void]> };
    };
    const cb = onChange.mock.calls[onChange.mock.calls.length - 1][0];
    await act(async () => { cb(event, session); });
  }

  function Where() {
    const { pathname, search } = useLocation();
    return <p>at {pathname + search}</p>;
  }
  async function openAdmin() {
    await act(async () => {
      render(
        <QueryClientProvider client={new QueryClient()}>
          <MemoryRouter initialEntries={['/admin/content?tab=2']}>
            <AuthProvider>
              <Probe />
              <Routes>
                <Route path="/admin/content" element={<ProtectedRoute requireAdmin><p>console</p></ProtectedRoute>} />
                <Route path="/auth" element={<Where />} />
              </Routes>
            </AuthProvider>
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });
  }

  it('ProtectedRoute sends a session that owes a code to /auth, keeping the page', async () => {
    mfa.getAuthenticatorAssuranceLevel.mockResolvedValue(PENDING);
    reloadWith(session);
    await openAdmin();
    expect(screen.queryByText('console')).toBeNull();
    expect(screen.getByText(`at /auth?redirect=${encodeURIComponent('/admin/content?tab=2')}`)).toBeTruthy();
  });

  it('ProtectedRoute still opens the console for an admin with no factor', async () => {
    mfa.getAuthenticatorAssuranceLevel.mockResolvedValue(NO_FACTOR);
    reloadWith(session);
    await openAdmin();
    expect(await screen.findByText('console')).toBeTruthy();
  });

  it('counter-case: with no factor every path signs in, and a same-token re-emit changes nothing', async () => {
    mfa.getAuthenticatorAssuranceLevel.mockResolvedValue(NO_FACTOR);
    reloadWith(session);
    await mount();
    expect(flags.isAuthenticated).toBe(true);
    await emit('INITIAL_SESSION');
    expect(flags.isAdmin).toBe(true);
    const before = renders;
    await emit('SIGNED_IN');
    // WEB-UX-008: no state change on a tab focus, so nothing re-renders.
    expect(renders).toBe(before);
    expect(flags.isAuthenticated).toBe(true);
  });
});

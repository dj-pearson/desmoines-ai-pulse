/** `scope` from check-login-attempt. Absent from an older deploy of it. */
export type LockoutScope = "account" | "network";

export function lockoutReason(scope: LockoutScope | undefined): string {
  return scope === "account"
    ? "Too many tries for this email from your connection."
    : "Too many sign-in tries from this network. It is not your account.";
}

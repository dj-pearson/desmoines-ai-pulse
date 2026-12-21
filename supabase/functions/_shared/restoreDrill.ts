/**
 * When did the off-platform backup last restore? (WEB-OPS-031)
 *
 * .github/workflows/database-restore-drill.yml restores the newest dump into a
 * scratch Postgres every week and is green only when the counts match, so its
 * last successful run IS the restore check. The repo is public, so the read
 * needs no token. A read that fails is Unavailable with its reason, never a
 * verdict on the backup.
 */
const DRILL_RUNS_URL =
  "https://api.github.com/repos/dj-pearson/desmoines-ai-pulse/actions/workflows/database-restore-drill.yml/runs?status=success&per_page=20";
/** A manual run on any other branch may be testing a changed drill. */
const TRUSTED_BRANCHES = ["develop", "main"];
/** Weekly drill: two missed Sundays, plus a day of slack. */
export const DRILL_STALE_DAYS = 15;

export interface RestoreDrill {
  lastSuccessAt: string | null;
  ageDays: number | null;
  stale: boolean;
  /** Set when there's nothing to judge: the read failed, or no drill has passed yet. */
  unavailable: string | null;
}

const unavailable = (reason: string): RestoreDrill => ({
  lastSuccessAt: null,
  ageDays: null,
  stale: false,
  unavailable: reason,
});

export async function readRestoreDrill(fetchImpl: typeof fetch = fetch, now = Date.now()): Promise<RestoreDrill> {
  let runs: { head_branch?: string; updated_at?: string }[];
  try {
    const res = await fetchImpl(DRILL_RUNS_URL, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "backup-verifier" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return unavailable(`GitHub answered ${res.status} for the restore drill's runs`);
    const body = await res.json();
    if (!Array.isArray(body?.workflow_runs)) return unavailable("GitHub sent no run list for the restore drill");
    runs = body.workflow_runs;
  } catch (e) {
    return unavailable(`could not read the restore drill's runs (${e instanceof Error ? e.name : "error"})`);
  }
  const times = runs
    .filter((r) => TRUSTED_BRANCHES.includes(r.head_branch ?? ""))
    .map((r) => Date.parse(r.updated_at ?? ""))
    .filter((t) => !Number.isNaN(t));
  if (times.length === 0) return unavailable("no restore drill has ever succeeded");
  const last = Math.max(...times);
  const ageDays = Math.round(((now - last) / 86_400_000) * 10) / 10;
  return { lastSuccessAt: new Date(last).toISOString(), ageDays, stale: ageDays > DRILL_STALE_DAYS, unavailable: null };
}

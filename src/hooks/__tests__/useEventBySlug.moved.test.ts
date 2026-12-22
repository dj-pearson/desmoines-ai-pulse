import { describe, it, expect, beforeEach, vi } from "vitest";

/**
 * An event that moved to another day keeps its old link (WEB-BE-082). Its slug
 * carries the day, so the candidate read, one day either side of it, stopped
 * finding the row and the shared or indexed URL showed "Event Not Found".
 *
 * The fake applies the filters these lookups depend on, so a row is found only
 * by the read that would find it in Postgres.
 */

interface Row {
  id: string;
  title: string;
  date: string;
  previous_days?: string[];
  is_merged?: boolean;
  merged_into?: string;
  archived_at?: string;
}

let rows: Row[] = [];
let movedReads = 0;
let movedError: { code: string; message: string } | null = null;

function tableQuery() {
  const tests: ((r: Row) => boolean)[] = [];
  let moved = false;
  const chain: Record<string, unknown> = {};
  const on = (name: string, add: (...a: string[]) => void) => {
    chain[name] = (...a: string[]) => {
      add(...a);
      return chain;
    };
  };
  for (const m of ["select", "order", "limit", "ilike", "not"]) on(m, () => {});
  on("neq", (col) => tests.push((r) => !(col === "is_merged" && r.is_merged)));
  on("is", () => tests.push((r) => !r.archived_at));
  on("or", () => tests.push((r) => Boolean(r.is_merged || r.archived_at)));
  on("eq", (_col, id) => tests.push((r) => r.id === id));
  on("gte", (_col, from) => tests.push((r) => r.date >= from));
  on("lt", (_col, to) => tests.push((r) => r.date < to));
  on("filter", (col, op, value) => {
    expect([col, op]).toEqual(["previous_days", "cs"]);
    moved = true;
    movedReads++;
    tests.push((r) => (r.previous_days ?? []).includes(value.slice(1, -1)));
  });
  const answer = () => {
    if (moved && movedError) return { data: null, error: movedError };
    return { data: rows.filter((r) => tests.every((t) => t(r))), error: null };
  };
  chain.maybeSingle = () => Promise.resolve({ data: answer().data?.[0] ?? null, error: null });
  chain.then = (resolve: (v: unknown) => unknown) => Promise.resolve(answer()).then(resolve);
  return chain;
}

vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: () => tableQuery() } }));

const { fetchEventBySlug } = await import("../useEventBySlug");

const OLD_LINK = "jazz-night-2026-10-01";
const MOVED: Row = { id: "jazz", title: "Jazz Night", date: "2026-10-16T00:00:00Z", previous_days: ["2026-10-01"] };

describe("the old link of an event that moved", () => {
  beforeEach(() => {
    rows = [MOVED];
    movedReads = 0;
    movedError = null;
  });

  it("finds the event at its new date", async () => {
    expect(await fetchEventBySlug(OLD_LINK)).toMatchObject({ event: { id: "jazz" }, archived: false });
  });

  it("is not handed to another event that now has that day", async () => {
    // The day's only event, sharing the word "night": pickSlugCandidate's guess.
    rows = [{ id: "trivia", title: "Trivia Night", date: "2026-10-01T23:00:00Z" }, MOVED];
    expect((await fetchEventBySlug(OLD_LINK))?.event.id).toBe("jazz");
  });

  it("belongs to the row that is on that day under that title, with no extra request", async () => {
    rows = [MOVED, { id: "replacement", title: "Jazz Night", date: "2026-10-01T23:00:00Z" }];
    expect((await fetchEventBySlug(OLD_LINK))?.event.id).toBe("replacement");
    expect(movedReads).toBe(0);
  });

  it("stays not found when two same-title events left that day for different days", async () => {
    rows = [MOVED, { ...MOVED, id: "jazz-2", date: "2026-10-23T00:00:00Z" }];
    expect(await fetchEventBySlug(OLD_LINK)).toBeNull();
  });

  it("does not match a different title that left the same day", async () => {
    expect(await fetchEventBySlug("jazz-2026-10-01")).toBeNull();
  });

  it("follows a moved row that was then merged or archived", async () => {
    rows = [{ ...MOVED, is_merged: true, merged_into: "kept" }, { id: "kept", title: "Jazz Night at Noce", date: MOVED.date }];
    expect((await fetchEventBySlug(OLD_LINK))?.event.id).toBe("kept");
    rows = [{ ...MOVED, archived_at: "2026-11-20T00:00:00Z" }];
    expect(await fetchEventBySlug(OLD_LINK)).toMatchObject({ event: { id: "jazz" }, archived: true });
  });

  it("is only a miss before the migration, and an error when the read fails", async () => {
    movedError = { code: "42703", message: "column events.previous_days does not exist" };
    expect(await fetchEventBySlug(OLD_LINK)).toBeNull();
    movedError = { code: "57014", message: "statement timeout" };
    await expect(fetchEventBySlug(OLD_LINK)).rejects.toMatchObject({ code: "57014" });
  });

  it("does not send Postgres a day that is not on the calendar", async () => {
    await fetchEventBySlug("jazz-night-2026-02-31");
    expect(movedReads).toBe(0);
  });
});

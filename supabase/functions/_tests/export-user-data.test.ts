import { assert, assertEquals } from "jsr:@std/assert@1";
import { type PageQuery, PAGE_SIZE, readAllRows } from "../_shared/pagedRead.ts";
import { PURGE_TABLES, RETAINED_TABLES } from "../_shared/userDataTables.ts";

const SOURCE = await Deno.readTextFile(
  new URL("../export-user-data/index.ts", import.meta.url),
);

/**
 * XPLAT-007 / WEB-LEGAL-004 - the right of access must not drift from the right
 * of erasure again.
 *
 * The defect these guard against is not a crash. The previous export read eight
 * hardcoded tables, three of which do not exist, and told the user the result
 * was "personal data we hold about your account" while omitting 57 tables the
 * deletion path acknowledges holding. Nothing failed; the document was just
 * wrong, and stayed wrong because no test could tell.
 */

Deno.test("the export sources its tables from PURGE_TABLES, not its own list", () => {
  assert(
    SOURCE.includes("PURGE_TABLES"),
    "sourcing from the shared list is what keeps access and erasure consistent",
  );
  // A hardcoded array of table names is exactly what this replaced.
  const arrayLiterals = SOURCE.match(/\[\s*"[a-z_]+"\s*,\s*"[a-z_]+"/g) ?? [];
  assertEquals(
    arrayLiterals.length,
    0,
    "an inline table list here would drift from PURGE_TABLES the first time either changed",
  );
});

Deno.test("retained tables are exported too, with their basis", () => {
  // A right of access is not a right of erasure. Data we decline to delete is
  // data the user is MORE entitled to see, not less.
  assert(SOURCE.includes("RETAINED_TABLES"));
  assert(
    SOURCE.includes("retentionBasis"),
    "the reason each table is kept has to reach the user, not just the fact",
  );
});

Deno.test("every query is scoped to the authenticated user", () => {
  // The function runs with the service role, so scoping is the only thing
  // between it and someone else's data.
  assert(SOURCE.includes('.eq("user_id", userId)'));
  assert(
    SOURCE.includes("supabase.auth.getUser(token)"),
    "the id must come from the token, never from the request",
  );
});

Deno.test("the user id is never taken from the request body", () => {
  // The failure mode this prevents: an export endpoint that accepts a userId
  // parameter is an account-data disclosure for anyone who guesses a uuid.
  const readsBody = /req\.json\(\)/.test(SOURCE);
  assertEquals(readsBody, false, "this handler must not read a request body at all");
});

Deno.test("a table that cannot be read is reported, not swallowed", () => {
  // The old export commented that an error on one table "doesn't block the whole
  // export" and then dropped it. Three non-existent tables hid there for months.
  assert(SOURCE.includes("unavailable"));
  assert(
    SOURCE.includes("error.code"),
    "the PostgREST code is what identifies a missing table (42P01) versus a permission problem",
  );
});

Deno.test("the export reports how many tables it considered", () => {
  // So an absent key reads as "nothing here" rather than "not looked at".
  assert(SOURCE.includes("tablesConsidered"));
});

Deno.test("access and erasure cover the same ground", () => {
  // Not a source-scan: the actual invariant. If these two lists ever stop being
  // the union the export walks, this is the test that says so.
  const covered = new Set([...PURGE_TABLES, ...Object.keys(RETAINED_TABLES)]);
  assertEquals(covered.size, PURGE_TABLES.length + Object.keys(RETAINED_TABLES).length,
    "a table in both lists would be exported twice and is a classification bug");
  assert(PURGE_TABLES.length > 50, `expected the full purge list, got ${PURGE_TABLES.length}`);
});

type Row = Record<string, unknown>;

/** A table behind PostgREST: missing order columns are 42703, `cap` is its row limit. */
function table(
  rows: Row[],
  opts: { columns?: string[]; cap?: number; failFrom?: number; error?: { code?: string; message: string } } = {},
) {
  const asked: string[] = [];
  const columns = opts.columns ?? ["id", "created_at"];
  const query = (): PageQuery => {
    let order: string | null = null;
    let from = 0;
    let to = Infinity;
    const builder: PageQuery = {
      order(column) {
        order = column;
        return builder;
      },
      range(a, b) {
        [from, to] = [a, b];
        return builder;
      },
      then(ok, bad) {
        asked.push(`${order}:${from}`);
        const answer = opts.error || (opts.failFrom !== undefined && from >= opts.failFrom)
          ? { data: null, error: opts.error ?? { message: "statement timeout" }, count: null }
          : order && !columns.includes(order)
          ? { data: null, error: { code: "42703", message: `column ${order} does not exist` }, count: null }
          : {
            data: rows.slice(from, Math.min(to + 1, from + (opts.cap ?? PAGE_SIZE))),
            error: null,
            count: rows.length,
          };
        return Promise.resolve(answer).then(ok, bad);
      },
    };
    return builder;
  };
  return { query, asked };
}
const many = (n: number, extra: (i: number) => Row = () => ({})) =>
  Array.from({ length: n }, (_, i) => ({ id: `r${i}`, ...extra(i) }));

Deno.test("a 2,500-row history is exported whole", async () => {
  const t = table(many(2500));
  const got = await readAllRows(t.query);
  assertEquals(got.rows.length, 2500);
  assertEquals(new Set(got.rows.map((r) => r.id)).size, 2500);
  assertEquals(got.missing, undefined);
  assertEquals(t.asked, ["id:0", "id:1000", "id:2000"]);
});

Deno.test("a server cap below the page size does not lose rows", async () => {
  const got = await readAllRows(table(many(950), { cap: 200 }).query);
  assertEquals(got.rows.length, 950);
  assertEquals(got.missing, undefined);
});

Deno.test("a table without an id falls back to created_at", async () => {
  const rows = Array.from({ length: 1500 }, (_, i) => ({ created_at: `t${i}`, n: i }));
  const t = table(rows, { columns: ["created_at"] });
  const got = await readAllRows(t.query);
  assertEquals(got.rows.length, 1500);
  assertEquals(got.missing, undefined);
  assertEquals(t.asked[1], "created_at:0");
});

Deno.test("a table that cannot be ordered is whole in one page or says it is not", async () => {
  const small = await readAllRows(table([{ n: 1 }, { n: 2 }], { columns: [] }).query);
  assertEquals(small.rows.length, 2);
  assertEquals(small.missing, undefined);
  const long = await readAllRows(table(many(1200), { columns: [] }).query);
  assertEquals(long.rows.length, 1000);
  assertEquals(long.missing, "Read 1000 of 1200 rows.");
});

Deno.test("a failing table is an error; a failure part way keeps what was read", async () => {
  const gone = await readAllRows(table([], { error: { code: "42P01", message: "no such table" } }).query);
  assertEquals(gone.error?.code, "42P01");
  assertEquals(gone.rows, []);
  const cut = await readAllRows(table(many(2500), { failFrom: 1000 }).query);
  assertEquals(cut.rows.length, 1000);
  assertEquals(cut.error, undefined);
  assert(cut.missing?.startsWith("Read 1000 of 2500 rows"), cut.missing);
});

Deno.test("the handler reports a shortfall as TRUNCATED and keeps the rows", () => {
  assert(SOURCE.includes("readAllRows("));
  assert(SOURCE.includes('unavailable.push({ table, code: "TRUNCATED", message: missing })'));
  assert(SOURCE.includes('{ count: "exact" }'));
});

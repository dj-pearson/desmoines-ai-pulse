// Run with:
//   deno test --allow-read --allow-net --allow-env --allow-sys supabase/functions/_tests/creative-auto-publish.test.ts
//
// LEAP-001: auto-approval set is_approved and left the artwork in the private
// review bucket with image_url null, so an approved, paid ad ran without its
// image. The real handler runs here against a stubbed PostgREST, Storage and
// Claude. No request leaves the process.

import { strict as assert } from "node:assert";

const REPO = new URL("../../../", import.meta.url);
const PNG = new Uint8Array([137, 80, 78, 71]);
const PATH = "c1/top_banner/1.png";
const PUBLIC_URL = `http://db.test/storage/v1/object/public/ad-creatives/${PATH}`;

const env = { SUPABASE_URL: "http://db.test", SUPABASE_SERVICE_ROLE_KEY: "service-test", ANTHROPIC_API_KEY: "test" };

interface Run {
  approved: boolean;
  /** What was written to campaign_creatives. */
  saved: Record<string, unknown>;
  /** Objects in the public bucket, by path. */
  published: Map<string, { type: string | null; bytes: Uint8Array }>;
  discarded: string[];
  /** Every image URL the reviewer looked at. */
  looked: string[];
  audits: string[];
}

let handler: ((req: Request) => Promise<Response>) | null = null;

async function review(
  creative: Record<string, unknown>,
  fail: { publish?: boolean; save?: boolean; unsafe?: boolean; now?: Record<string, unknown> } = {},
): Promise<Run> {
  const run: Run = { approved: false, saved: {}, published: new Map(), discarded: [], looked: [], audits: [] };
  const before = new Map(Object.keys(env).map((k) => [k, Deno.env.get(k)]));
  for (const [k, v] of Object.entries(env)) Deno.env.set(k, v);
  const realFetch = globalThis.fetch;
  const realServe = Deno.serve;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    if (url.hostname === "api.anthropic.com") {
      return Response.json({ content: [{ type: "text", text: fail.unsafe ? "UNSAFE" : "SAFE" }], stop_reason: "end_turn" });
    }
    if (url.hostname !== "db.test") return new Response(null, { status: 200 }); // the advertiser's site

    const path = url.pathname;
    if (req.method === "HEAD") {
      run.looked.push(path);
      return new Response(null, { headers: { "content-type": "image/png" } });
    }
    const review = "/storage/v1/object/ad-creatives-review";
    if (path.startsWith("/storage/v1/object/sign/ad-creatives-review/")) {
      return Response.json({ signedURL: `/object/sign/ad-creatives-review/${PATH}?token=t` });
    }
    if (path === `${review}/${PATH}` && req.method === "GET") {
      return new Response(PNG, { headers: { "content-type": "image/png" } });
    }
    if (path === review && req.method === "DELETE") {
      run.discarded.push(...(await req.json()).prefixes);
      return Response.json([]);
    }
    if (path.startsWith("/storage/v1/object/ad-creatives/")) {
      if (fail.publish) return Response.json({ message: "bucket is down", error: "x", statusCode: "500" }, { status: 500 });
      // Read from init: storage-js sends the file in a field with no name, and
      // Deno drops that field when it parses the request back.
      const file = [...(init!.body as FormData).values()].find((v): v is File => v instanceof File)!;
      run.published.set(path.replace("/storage/v1/object/ad-creatives/", ""), {
        type: file.type,
        bytes: new Uint8Array(await file.arrayBuffer()),
      });
      return Response.json({ Key: path, Id: "o1" });
    }
    if (path === "/rest/v1/campaign_creatives" && req.method === "PATCH") {
      if (fail.save) return Response.json({ message: "save failed" }, { status: 500 });
      // The row as it stands when the verdict is saved, matched by the filters.
      const row: Record<string, unknown> = { ...creative, ...fail.now };
      for (const [column, filter] of url.searchParams) {
        if (column === "select") continue;
        const value = row[column] ?? null;
        if (filter !== (value === null ? "is.null" : `eq.${value}`)) return Response.json([]);
      }
      run.saved = await req.json();
      return Response.json([{ id: row.id }]);
    }
    if (path === "/rest/v1/campaign_creatives") return Response.json(creative);
    if (path === "/rest/v1/campaigns") return Response.json({ status: "pending_creative" });
    if (path === "/rest/v1/security_audit_logs") {
      run.audits.push((await req.json()).action);
      return new Response(null, { status: 201 });
    }
    return Response.json([]);
  }) as typeof fetch;
  try {
    if (!handler) {
      // deno-lint-ignore no-explicit-any
      (Deno as any).serve = (h: typeof handler) => { handler = h; };
      await import(new URL("supabase/functions/campaign-creative-review/index.ts", REPO).href);
    }
    const res = await handler!(new Request("https://fn.test", {
      method: "POST",
      headers: { Authorization: "Bearer service-test" },
      body: JSON.stringify({ creativeId: "k1" }),
    }));
    assert.equal(res.status, 200, await res.clone().text());
    run.approved = (await res.json()).approved;
    return run;
  } finally {
    globalThis.fetch = realFetch;
    // deno-lint-ignore no-explicit-any
    (Deno as any).serve = realServe;
    for (const [k, v] of before) {
      if (v === undefined) Deno.env.delete(k);
      else Deno.env.set(k, v);
    }
  }
}

const upload = (placement: string, w: number, h: number) => ({
  id: "k1", campaign_id: "c1", placement_type: placement, review_path: PATH, image_url: null,
  title: "Local Brewery", description: "Two for one", cta_text: "Visit", link_url: "https://beer.example/",
  dimensions_width: w, dimensions_height: h,
});

// The supabase-js auth client starts a timer.
const test = (name: string, fn: () => Promise<void>) =>
  Deno.test({ name, fn, sanitizeOps: false, sanitizeResources: false });

test("an auto-approved creative of any uploaded placement has its artwork published first", async () => {
  for (const [placement, w, h] of [
    ["top_banner", 970, 90], ["below_fold", 728, 90], ["featured_spot", 300, 250], ["newsletter_sponsor", 280, 120],
  ] as const) {
    const run = await review(upload(placement, w, h));
    assert.equal(run.approved, true, `${placement}: ${JSON.stringify(run.saved)}`);
    assert.deepEqual([run.saved.is_approved, run.saved.image_url], [true, PUBLIC_URL], placement);
    assert.deepEqual(run.published.get(PATH), { type: "image/png", bytes: PNG }, "the reviewed file, same path, same type");
    assert.deepEqual(run.discarded, [PATH], "the private copy is cleaned up");
    assert.deepEqual(run.audits, ["creative_auto_approved"]);
  }
});

test("artwork that can't be published waits for a person, and is not rejected", async () => {
  const run = await review(upload("top_banner", 970, 90), { publish: true });
  assert.equal(run.approved, false);
  assert.equal(run.saved.is_approved, false);
  assert.equal(run.saved.rejection_reason, null, "the advertiser did nothing wrong");
  assert.match(String(run.saved.auto_review_reasons), /not published: could not publish the image: bucket is down/);
  assert.ok(!("image_url" in run.saved));
  assert.deepEqual(run.discarded, [], "the admin still needs the review copy");
  assert.deepEqual(run.audits, ["creative_review_deferred"]);
});

test("a creative that fails review never leaves the private bucket", async () => {
  const run = await review(upload("top_banner", 970, 90), { unsafe: true });
  assert.equal(run.saved.is_approved, false);
  assert.equal(run.published.size, 0);
});

test("a verdict that did not save is not reported or logged as an approval", async () => {
  const run = await review(upload("top_banner", 970, 90), { save: true });
  assert.equal(run.approved, false);
  assert.deepEqual([run.discarded, run.audits], [[], []]);
});

test("a re-review looks at the new upload, and one already public is left alone", async () => {
  const old = "http://db.test/storage/v1/object/public/ad-creatives/c1/top_banner/0.png";
  const swapped = await review({ ...upload("top_banner", 970, 90), image_url: old });
  assert.ok(swapped.looked.every((p) => p.includes("/sign/ad-creatives-review/")), "not the artwork it replaces");
  assert.equal(swapped.saved.image_url, PUBLIC_URL);

  // Only the copy changed: the file was published at the first approval and its
  // review copy is gone.
  const sameImage = await review({ ...upload("top_banner", 970, 90), image_url: PUBLIC_URL });
  assert.equal(sameImage.approved, true);
  assert.equal(sameImage.published.size, 0);
  assert.ok(!("image_url" in sameImage.saved));
});

test("a verdict on a creative that changed during the review is not saved", async () => {
  const creative = upload("featured_spot", 300, 250);
  for (const now of [{ link_url: "https://elsewhere.example/" }, { is_approved: true, image_url: PUBLIC_URL, auto_reviewed: true }]) {
    const run = await review(creative, { now });
    assert.equal(run.approved, false);
    assert.deepEqual(run.saved, {});
    assert.deepEqual(run.discarded, [], "the review copy stays for the next review");
    assert.deepEqual(run.audits, []);
  }
});

test("the mobile banner size the form sells is not rejected", async () => {
  for (const placement of ["top_banner", "below_fold"]) {
    assert.equal((await review(upload(placement, 320, 50))).approved, true, placement);
  }
});

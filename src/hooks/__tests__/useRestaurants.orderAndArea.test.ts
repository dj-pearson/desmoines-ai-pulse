import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Offset pages need a unique last sort key, an area takes the table path, and
 * "nearest" keeps the order restaurants_within_radius_v2 returns.
 */
interface Call {
  method: string;
  args: unknown[];
}
let source: { from?: string; rpc?: unknown[] }[] = [];
let calls: Call[] = [];

function builder() {
  const chain: Record<string, unknown> = {};
  for (const m of ["select", "neq", "textSearch", "in", "gte", "lte", "eq", "or", "order", "limit", "range"]) {
    chain[m] = (...args: unknown[]) => {
      calls.push({ method: m, args });
      return chain;
    };
  }
  chain.returns = () => Promise.resolve({ data: [], error: null, count: 0 });
  return chain;
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => (source.push({ from: table }), builder()),
    rpc: (...args: unknown[]) => {
      source.push({ rpc: args });
      return args[0] === "get_rotated_restaurants" ? Promise.resolve({ data: [], error: null }) : builder();
    },
  },
}));

const { fetchRestaurantList } = await import("../useRestaurants");
type Filters = Parameters<typeof fetchRestaurantList>[0];

const of = (method: string) => calls.filter((c) => c.method === method).map((c) => c.args);
const ORIGIN = { latitude: 41.73, longitude: -93.6 };

beforeEach(() => {
  source = [];
  calls = [];
});

describe("every table order ends in id", () => {
  const cases: [string, Filters][] = [
    ["popularity, off the rotation RPC", { sortBy: "popularity", tags: ["vegan"] }],
    ["popularity, sponsored", { sponsoredOnly: true }],
    ["rating", { sortBy: "rating" }],
    ["newest", { sortBy: "newest" }],
    ["alphabetical", { sortBy: "alphabetical" }],
    ["price_low", { sortBy: "price_low" }],
    ["price_high", { sortBy: "price_high" }],
    ["a sort nobody knows", { sortBy: "bogus" as Filters["sortBy"] }],
  ];
  it.each(cases)("%s", async (_name, filters) => {
    await fetchRestaurantList({ ...filters, limit: 30, offset: 30 });
    expect(of("order").at(-1)).toEqual(["id", { ascending: true }]);
    expect(of("order").length).toBeGreaterThan(1);
  });

  it("adds no order to the relevance search, which returns best match first", async () => {
    await fetchRestaurantList({ search: "pizza", limit: 30 });
    expect(source[0].rpc?.[0]).toBe("search_restaurants_by_relevance");
    expect(of("order")).toEqual([]);
  });
});

describe("area", () => {
  it("leaves the rotation RPC for the table and sends the town as its own or=", async () => {
    await fetchRestaurantList({ area: "ankeny", limit: 30 });
    expect(source[0]).toEqual({ from: "restaurants" });
    const ors = of("or").map((a) => String(a[0]));
    expect(ors.filter((o) => o.includes("Ankeny"))).toHaveLength(1);
    expect(ors.find((o) => o.includes("Ankeny"))).toMatch(/^city\.ilike\.Ankeny,and\(city\.is\.null,/);
  });

  it("sends a district as its box", async () => {
    await fetchRestaurantList({ area: "east-village" });
    expect(of("or").map((a) => a[0])).toContain(
      "and(latitude.gte.41.583,latitude.lte.41.598,longitude.gte.-93.6165,longitude.lte.-93.6)",
    );
  });

  it("joins the sponsored query too", async () => {
    await fetchRestaurantList({ area: "ankeny", sponsoredOnly: true });
    expect(of("or").some((a) => String(a[0]).includes("Ankeny"))).toBe(true);
  });

  it("an unknown area filters nothing and keeps the rotation", async () => {
    await fetchRestaurantList({ area: "atlantis" });
    expect(source[0].rpc?.[0]).toBe("get_rotated_restaurants");
  });
});

describe("nearest", () => {
  it("reads the radius RPC with the same filters and adds no order", async () => {
    await fetchRestaurantList({ sortBy: "nearest", origin: ORIGIN, cuisine: ["Thai"], area: "ankeny", limit: 30, offset: 60 });
    expect(source).toHaveLength(1);
    expect(source[0].rpc).toEqual([
      "restaurants_within_radius_v2",
      { center_lat: 41.73, center_lng: -93.6, radius_miles: 50, limit_count: 200 },
      { count: "exact" },
    ]);
    expect(of("order")).toEqual([]);
    expect(of("in")).toEqual([["cuisine", ["Thai"]]]);
    expect(of("or").some((a) => String(a[0]).includes("Ankeny"))).toBe(true);
    expect(of("range")).toEqual([[60, 89]]);
  });

  it("without a position is the recommended list", async () => {
    await fetchRestaurantList({ sortBy: "nearest" });
    expect(source[0].rpc?.[0]).toBe("get_rotated_restaurants");
  });

  it("a position alone changes nothing when another sort is picked", async () => {
    await fetchRestaurantList({ sortBy: "rating", origin: ORIGIN });
    expect(source[0]).toEqual({ from: "restaurants" });
  });
});

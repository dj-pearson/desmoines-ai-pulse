import { describe, expect, it } from "vitest";
import type { SearchResult } from "@/hooks/useAdvancedSearch";
import { searchResultLink } from "@/lib/searchResultLink";

/**
 * WEB-PERF-031: the advanced search linked attractions and playgrounds by
 * createSlug(title). The backfill suffixed duplicate names, so the second
 * "Riverview Park" playground is riverview-park-2 and a name-built link
 * opened the first park instead.
 */
function result(over: Partial<SearchResult>): SearchResult {
  return { id: "row-1", type: "attraction", title: "Riverview Park", location: "Des Moines", ...over };
}

describe("searchResultLink", () => {
  it("links a duplicate-name attraction by its stored slug", () => {
    expect(searchResultLink(result({ slug: "riverview-park-2" }))).toBe("/attractions/riverview-park-2");
  });

  it("links a duplicate-name playground by its stored slug", () => {
    expect(searchResultLink(result({ type: "playground", slug: "riverview-park-2" }))).toBe(
      "/playgrounds/riverview-park-2",
    );
  });

  it("falls back to the name when the row has no stored slug", () => {
    expect(searchResultLink(result({ slug: null }))).toBe("/attractions/riverview-park");
    expect(searchResultLink(result({ type: "playground" }))).toBe("/playgrounds/riverview-park");
  });

  it("never links an attraction or playground by id (the detail route resolves by slug only)", () => {
    expect(searchResultLink(result({ title: "", slug: null }))).toBe("/attractions");
    expect(searchResultLink(result({ type: "playground", title: "" }))).toBe("/playgrounds");
  });

  it("keeps restaurants on slug, then id", () => {
    expect(searchResultLink(result({ type: "restaurant", slug: "lucca" }))).toBe("/restaurants/lucca");
    expect(searchResultLink(result({ type: "restaurant", slug: null }))).toBe("/restaurants/row-1");
  });

  it("links an undated event by id", () => {
    expect(searchResultLink(result({ type: "event", id: "ev 1" }))).toBe("/events/ev%201");
  });
});

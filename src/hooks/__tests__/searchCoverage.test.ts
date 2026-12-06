import { describe, expect, it } from "vitest";
import { searchCoverage, type NLPSearchBody } from "@/hooks/useSearchResults";
import type { SearchResultType } from "@/lib/searchResultHref";

/**
 * WEB-UX-096: /search must tell "nothing matched" from "nothing could be
 * searched". searchCoverage decides which; the page renders ErrorState on
 * allFailed and a note naming `failed` otherwise.
 */

const ALL: SearchResultType[] = ["events", "restaurants", "attractions", "hotels"];

function body(results: NLPSearchBody["results"], extra: Partial<NLPSearchBody> = {}): NLPSearchBody {
  return { success: true, results, ...extra };
}

const nlpFailed = { data: null, isError: true };
const keywordFine = { failed: [] as SearchResultType[], skipped: [] as SearchResultType[] };

describe("searchCoverage", () => {
  it("every leg failed: allFailed, every type named", () => {
    const c = searchCoverage(nlpFailed, { failed: ALL, skipped: [] });
    expect(c.allFailed).toBe(true);
    expect(c.failed).toEqual(ALL);
  });

  it("counter-check: a genuine empty answer is not a failure", () => {
    const c = searchCoverage(nlpFailed, keywordFine);
    expect(c).toEqual({ failed: [], allFailed: false });
    const understoodEmpty = searchCoverage(
      { data: body({ events: [], restaurants: [], attractions: [], hotels: [] }), isError: false },
      keywordFine,
    );
    expect(understoodEmpty).toEqual({ failed: [], allFailed: false });
  });

  it("only hotels failed on the keyword leg after nlp-search failed: a partial failure naming hotels", () => {
    const c = searchCoverage(nlpFailed, { failed: ["hotels"], skipped: [] });
    expect(c).toEqual({ failed: ["hotels"], allFailed: false });
  });

  it("nlp-search answered a type, so its keyword leg failing loses nothing", () => {
    const c = searchCoverage(
      { data: body({ events: [], restaurants: [], attractions: [], hotels: [] }), isError: false },
      { failed: ALL, skipped: [] },
    );
    expect(c).toEqual({ failed: [], allFailed: false });
  });

  it("a type nlp-search reports in errors falls back to keyword, and is lost if that failed too", () => {
    const c = searchCoverage(
      {
        data: body({ events: [], restaurants: [], attractions: [], hotels: [] }, { errors: { restaurants: "timeout" } }),
        isError: false,
      },
      { failed: ["restaurants", "events"], skipped: [] },
    );
    expect(c).toEqual({ failed: ["restaurants"], allFailed: false });
  });

  it("an older deployment that never returns hotels does not answer them", () => {
    const c = searchCoverage(
      { data: body({ events: [], restaurants: [], attractions: [] }), isError: false },
      { failed: ["hotels"], skipped: [] },
    );
    expect(c.failed).toEqual(["hotels"]);
    const trusted = searchCoverage(
      { data: body({ events: [] }, { appliedFilters: [{ key: "type", label: "Events" }] }), isError: false },
      { failed: ["hotels"], skipped: [] },
    );
    expect(trusted.failed, "appliedFilters means an absent key was excluded on purpose").toEqual([]);
  });

  it("a degraded nlp answer is treated as no answer", () => {
    const c = searchCoverage(
      { data: body({ events: [], restaurants: [], attractions: [], hotels: [] }, { degraded: true }), isError: false },
      { failed: ALL, skipped: [] },
    );
    expect(c.allFailed).toBe(true);
  });

  it("skipped legs count toward allFailed but never trigger it alone", () => {
    expect(searchCoverage(nlpFailed, { failed: ["events", "restaurants"], skipped: ["attractions", "hotels"] }))
      .toEqual({ failed: ["events", "restaurants"], allFailed: true });
    expect(searchCoverage(nlpFailed, { failed: [], skipped: ["attractions", "hotels"] }))
      .toEqual({ failed: [], allFailed: false });
  });
});

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import cases from "../../../tests/fixtures/restaurant-ledger-cases.json";
import { RESTAURANT_AREAS } from "@/lib/restaurantAreas";
import { ledgerInArea, ledgerLine, ledgerPath, ledgerSourceName, type LedgerBasis, type LedgerEntry } from "@/lib/restaurantLedger";
import { ledgerFeedFromPath, ledgerFeedPath, renderLedgerCalendar, renderLedgerRss } from "@/lib/restaurantLedgerFeeds";

const entry = (over: Partial<LedgerEntry>): LedgerEntry => ({
  entry_id: "r1",
  kind: "opened",
  restaurant_id: "r1",
  slug: "a-place",
  name: "A Place",
  cuisine: "Thai",
  city: "Ankeny",
  location: null,
  latitude: null,
  longitude: null,
  event_date: "2026-12-03",
  expected_timeframe: null,
  date_basis: "opening_date",
  listed_at: "2026-11-01T12:00:00Z",
  source_url: null,
  ...over,
});
const AT = { today: "2026-12-27", stamp: new Date("2026-12-27T18:00:00Z") };

beforeAll(() => {
  vi.useFakeTimers();
  vi.setSystemTime(AT.stamp);
});
afterAll(() => {
  vi.useRealTimers();
});

describe("ledger lines, from the shared fixture", () => {
  it.each(cases.lines)("$name", ({ today, line, source, date_basis, ...rest }) => {
    const row = { ...rest, date_basis: date_basis as LedgerBasis };
    expect(ledgerLine(row, today)).toBe(line);
    expect(ledgerSourceName(row)).toBe(source);
  });

  it.each(cases.areas)("area: $name", ({ in: areas, name: _name, ...place }) => {
    const row = entry(place);
    expect(RESTAURANT_AREAS.filter((a) => ledgerInArea([row], a).length === 1).map((a) => a.slug)).toEqual(areas);
  });

  it("links a place by slug, then id, and links nothing without a page", () => {
    expect(ledgerPath(entry({}))).toBe("/restaurants/a-place");
    expect(ledgerPath(entry({ slug: null }))).toBe("/restaurants/r1");
    expect(ledgerPath(entry({ slug: null, restaurant_id: null }))).toBeNull();
  });
});

describe("ledger feeds", () => {
  it("every area has a path that reads back, and nothing else does", () => {
    for (const slug of [undefined, ...RESTAURANT_AREAS.map((a) => a.slug)]) {
      const feed = ledgerFeedFromPath(ledgerFeedPath("ics", slug));
      expect(feed?.format).toBe("ics");
      expect(feed?.area?.slug).toBe(slug);
    }
    for (const path of ["/feeds/restaurants", "/feeds/restaurants-narnia.xml", "/feeds/restaurants.json", "/feeds/x/restaurants.ics"]) {
      expect(ledgerFeedFromPath(path)).toBeNull();
    }
  });

  it("the calendar puts each row on its own Central day and skips one with no day", () => {
    const ics = renderLedgerCalendar(
      [
        entry({ kind: "closed", date_basis: "marked_closed", name: "Smith, Jones & Co" }),
        entry({ entry_id: "r2", kind: "announced", date_basis: "timeframe", event_date: null, expected_timeframe: "Spring 2027", name: "No Day Yet" }),
      ],
      undefined,
      AT,
    );
    expect(ics).toContain("SUMMARY:Closed: Smith\\, Jones & Co");
    expect(ics).toContain("DTSTART;VALUE=DATE:20261203");
    expect(ics).toContain("DTEND;VALUE=DATE:20261204");
    expect(ics).toContain("URL:https://desmoinesinsider.com/restaurants/a-place");
    expect(ics).toContain("UID:restaurant-r1@");
    expect(ics).not.toContain("No Day Yet");
    expect(ics).not.toContain("VALARM");
  });

  it("a place keeps its calendar entry when it opens, and is a new item in a reader", () => {
    const soon = entry({ kind: "announced", date_basis: "expected", event_date: "2026-12-30" });
    const open = entry({ kind: "opened", event_date: "2026-12-30" });
    const uid = (e: LedgerEntry) => /UID:.*/.exec(renderLedgerCalendar([e], undefined, AT))?.[0];
    const guid = (e: LedgerEntry) => /<guid.*/.exec(renderLedgerRss([e], undefined, AT))?.[0];
    expect(uid(soon)).toBe(uid(open));
    expect(guid(soon)).not.toBe(guid(open));
  });

  it("a scraped source cannot add lines to the calendar or a script link to the feed", () => {
    const scraped = entry({ slug: null, restaurant_id: null, source_url: "https://news.example.org/a\r\nATTACH:https://bad.example/x" });
    const ics = renderLedgerCalendar([scraped], undefined, AT);
    expect(ics.replace(/\r\n /g, "").split("\r\n").filter((l) => /^(URL|ATTACH)/.test(l))).toEqual([
      "URL:https://news.example.org/aATTACH:https://bad.example/x",
    ]);
    const script = renderLedgerRss([{ ...scraped, source_url: "javascript:alert(1)" }], undefined, AT);
    expect(script).toContain("<link>https://desmoinesinsider.com/restaurants/new</link>\n      <guid");
  });

  it("RSS is newest first, escapes names, and dates an announcement by when we listed it", () => {
    const ankeny = RESTAURANT_AREAS.find((a) => a.slug === "ankeny");
    const xml = renderLedgerRss(
      [
        entry({ kind: "announced", date_basis: "expected", event_date: "2027-02-01", listed_at: "2026-11-01T12:00:00Z", name: "Soup & <b>Salad</b>" }),
        entry({ entry_id: "r2", name: "Newer" }),
        entry({ entry_id: "r3", name: "Elsewhere", city: "Waukee" }),
      ],
      ankeny,
      AT,
    );
    expect(xml.indexOf("Newer")).toBeLessThan(xml.indexOf("Soup"));
    expect(xml).toContain("<title>Opening: Soup &amp; &lt;b&gt;Salad&lt;/b&gt;</title>");
    expect(xml).toContain("<pubDate>Sun, 01 Nov 2026 12:00:00 GMT</pubDate>");
    expect(xml).not.toContain("Elsewhere");
    expect(new DOMParser().parseFromString(xml, "application/xml").querySelector("parsererror")).toBeNull();
  });
});

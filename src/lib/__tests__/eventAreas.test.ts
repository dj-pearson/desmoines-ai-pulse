import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import {
  EVENT_AREAS,
  areaHubLink,
  findEventArea,
  isInBBox,
  eventInArea,
  applyEventArea,
  eventAreaOrFilter,
  type BBoxEventArea,
} from "@/lib/eventAreas";
import { SUBURBS, type SuburbSlug } from "@/lib/suburbs";

// Coordinates as known_venues holds them after 20261222120010,
// 20261223160010 and 20261224160010.
const VENUES: Record<string, [number, number]> = {
  "Wells Fargo Arena": [41.5925082, -93.6210723],
  "Civic Center": [41.5871908, -93.620488],
  "Principal Park": [41.5802173, -93.6166144],
  "Pappajohn Sculpture Park": [41.5850834, -93.6354864],
  "Science Center of Iowa": [41.5827401, -93.6208481],
  "Temple Theater": [41.5859734, -93.6303118],
  "Downtown Farmers Market": [41.585053, -93.6207083],
  "Western Gateway Park": [41.585315, -93.6351894],
  "Wooly's": [41.5899048, -93.6108781],
  "Botanical Garden": [41.5967526, -93.6139687],
  "The Ingersoll": [41.5866376, -93.6674153],
  "Des Moines Art Center": [41.583942, -93.6811866],
  "Community Playhouse": [41.5927717, -93.673876],
  "Hoyt Sherman Place": [41.5889555, -93.6381497],
  "Val Air Ballroom": [41.5853367, -93.7064721],
  "Iowa State Fairgrounds": [41.5954105, -93.5464497],
  "Confluence Brewing": [41.5683881, -93.6324033],
  "xBk Live": [41.5997929, -93.649295],
  "Exile Brewing": [41.5830167, -93.6370216],
  "Big Grove Brewery": [41.5864433, -93.6392446],
  "Scottish Rite Consistory": [41.5909128, -93.6252883],
  "HiFi Brew Lounge": [41.5874142, -93.6137827],
};

const EXPECTED: Record<string, string[]> = {
  downtown: [
    "Wells Fargo Arena",
    "Civic Center",
    "Principal Park",
    "Pappajohn Sculpture Park",
    "Science Center of Iowa",
    "Temple Theater",
    "Downtown Farmers Market",
    "Western Gateway Park",
    "Hoyt Sherman Place",
    "Exile Brewing",
    "Big Grove Brewery",
    "Scottish Rite Consistory",
  ],
  "east-village": ["Wooly's", "Botanical Garden", "HiFi Brew Lounge"],
  ingersoll: ["The Ingersoll", "Des Moines Art Center"],
  "valley-junction": [],
};

function bboxArea(slug: string): BBoxEventArea {
  const area = findEventArea(slug);
  if (!area || area.kind !== "bbox") throw new Error(`no bbox area ${slug}`);
  return area;
}

describe("eventAreas (events plan WP0 item 6)", () => {
  it("slugs are unique and every area the FAQ promises exists", () => {
    const slugs = EVENT_AREAS.map((a) => a.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    for (const s of ["altoona", "johnston", "windsor-heights", "des-moines", "downtown", "east-village", "valley-junction", "ingersoll"]) {
      expect(findEventArea(s), s).toBeDefined();
    }
    expect(findEventArea("nowhere")).toBeUndefined();
    expect(findEventArea(null)).toBeUndefined();
  });

  it.each(Object.entries(EXPECTED))("known venues inside %s are exactly the expected set", (slug, expected) => {
    const area = bboxArea(slug);
    const inside = Object.entries(VENUES)
      .filter(([, [lat, lng]]) => isInBBox(lat, lng, area.bbox))
      .map(([name]) => name);
    expect(inside.sort()).toEqual([...expected].sort());
  });

  it("bboxes do not overlap", () => {
    const boxes = EVENT_AREAS.filter((a): a is BBoxEventArea => a.kind === "bbox");
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i].bbox;
        const b = boxes[j].bbox;
        const overlaps = a.south < b.north && b.south < a.north && a.west < b.east && b.west < a.east;
        expect(overlaps, `${boxes[i].slug} / ${boxes[j].slug}`).toBe(false);
      }
    }
  });

  it("the iOS app's copy has the same boxes", () => {
    const swift = readFileSync("ios/DesMoinesInsider/Models/AppEnums.swift", "utf8");
    const boxes = [...swift.matchAll(/case \.\w+: return \((4[\d.]+), (-[\d.]+), (4[\d.]+), (-[\d.]+)\)/g)];
    expect(boxes.map((b) => b.slice(1).map(Number))).toEqual(
      EVENT_AREAS.filter((a): a is BBoxEventArea => a.kind === "bbox")
        .map(({ bbox: b }) => [b.south, b.west, b.north, b.east]),
    );
  });

  it("a city area is an exact match, so Des Moines excludes West Des Moines", () => {
    const dsm = findEventArea("des-moines")!;
    expect(eventInArea({ city: "Des Moines" }, dsm)).toBe(true);
    expect(eventInArea({ city: " des moines " }, dsm)).toBe(true);
    expect(eventInArea({ city: "West Des Moines" }, dsm)).toBe(false);
    expect(eventInArea({ city: null }, dsm)).toBe(false);
  });

  it("an event with no coordinates is in no bbox", () => {
    expect(eventInArea({ latitude: null, longitude: null }, bboxArea("downtown"))).toBe(false);
    expect(isInBBox(Number.NaN, -93.62, bboxArea("downtown").bbox)).toBe(false);
  });

  it("applyEventArea writes an exact ilike for Des Moines, a place group for a suburb, four bounds for bboxes", () => {
    const calls: string[] = [];
    const builder = {
      ilike(c: string, v: string) { calls.push(`ilike ${c} ${v}`); return builder; },
      or(v: string) { calls.push(`or ${v}`); return builder; },
      gte(c: string, v: number) { calls.push(`gte ${c} ${v}`); return builder; },
      lte(c: string, v: number) { calls.push(`lte ${c} ${v}`); return builder; },
    };
    expect(applyEventArea(builder, findEventArea("des-moines")!)).toBe(builder);
    expect(calls).toEqual(["ilike city Des Moines"]);
    calls.length = 0;
    applyEventArea(builder, findEventArea("ankeny")!);
    expect(calls).toEqual([`or ${eventAreaOrFilter(findEventArea("ankeny")!)}`]);
    calls.length = 0;
    applyEventArea(builder, bboxArea("east-village"));
    expect(calls).toEqual([
      "gte latitude 41.583",
      "lte latitude 41.598",
      "gte longitude -93.6165",
      "lte longitude -93.6",
    ]);
  });
});

describe("one definition of each suburb (events-pass2 WP5 items 5 and 6)", () => {
  it("every SUBURBS slug is a city area named for the suburb", () => {
    for (const [slug, suburb] of Object.entries(SUBURBS)) {
      const area = findEventArea(slug);
      expect(area, slug).toBeDefined();
      expect(area?.kind, slug).toBe("city");
      if (area?.kind === "city") {
        expect(area.city, slug).toBe(suburb.name);
        expect(area.locationFallback, slug).toBe(true);
      }
    }
  });

  it("every nearby suburb is a suburb page, and never the page itself", () => {
    for (const [slug, suburb] of Object.entries(SUBURBS)) {
      for (const near of suburb.nearby) {
        expect(Object.keys(SUBURBS), `${slug} -> ${near}`).toContain(near);
        expect(near).not.toBe(slug);
      }
    }
    const waukee: SuburbSlug = "waukee";
    expect(findEventArea(waukee)?.label).toBe("Waukee");
  });

  it("the place group is city first, then a null city with a location ending in the suburb", () => {
    expect(eventAreaOrFilter(findEventArea("urbandale")!)).toBe(
      'city.ilike.Urbandale,and(city.is.null,or(location.ilike."%, Urbandale",location.ilike."%, Urbandale, IA%",location.ilike."%, Urbandale, Iowa%"))'
    );
    expect(eventAreaOrFilter(findEventArea("des-moines")!)).toBeNull();
    expect(eventAreaOrFilter(bboxArea("downtown"))).toBeNull();
  });

  it("matches by place, not substring", () => {
    const urbandale = findEventArea("urbandale")!;
    expect(eventInArea({ city: "Urbandale", location: "Living History Farms" }, urbandale)).toBe(true);
    expect(eventInArea({ city: null, location: "Walnut Creek Park, Urbandale" }, urbandale)).toBe(true);
    expect(eventInArea({ city: null, location: "3600 86th St, Urbandale, IA 50322" }, urbandale)).toBe(true);
    // A street named for the suburb, in another city.
    expect(eventInArea({ city: "Des Moines", location: "4000 Urbandale Ave, Des Moines" }, urbandale)).toBe(false);
    expect(eventInArea({ city: null, location: "4000 Urbandale Ave, Des Moines, IA" }, urbandale)).toBe(false);
    // City wins: a city that isn't Urbandale never falls back to location.
    expect(eventInArea({ city: "Clive", location: "Something, Urbandale" }, urbandale)).toBe(false);
    // West Des Moines is not Des Moines, either way round.
    const wdm = findEventArea("west-des-moines")!;
    expect(eventInArea({ city: null, location: "Valley Junction, West Des Moines" }, wdm)).toBe(true);
    expect(eventInArea({ city: null, location: "Court Ave, Des Moines" }, wdm)).toBe(false);
  });
});

describe("areaHubLink", () => {
  it.each(Object.keys(SUBURBS) as SuburbSlug[])("%s goes to the hub filtered to that suburb", (slug) => {
    const link = areaHubLink(slug, SUBURBS[slug].name, 47);
    const location = new URLSearchParams(link!.to.split("?")[1]).get("location");
    expect(findEventArea(location)?.label).toBe(SUBURBS[slug].name);
    expect(link!.label).toBe(`See all 47 events in ${SUBURBS[slug].name}`);
  });

  it("gives no number when the page hit its cap, and no link without an area", () => {
    expect(areaHubLink("ankeny", "Ankeny", null)?.label).toBe("See all events in Ankeny");
    expect(areaHubLink("ames", "Ames", 12)).toBeNull();
  });
});

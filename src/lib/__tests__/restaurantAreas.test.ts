import { describe, expect, it } from "vitest";
import { EVENT_AREAS, eventAreaOrFilter, eventInArea, findEventArea } from "@/lib/eventAreas";
import {
  findRestaurantArea,
  RESTAURANT_AREAS,
  restaurantAreaForCity,
  restaurantAreaOrFilter,
  restaurantInArea,
} from "@/lib/restaurantAreas";

const DSM = findRestaurantArea("des-moines")!;
const WDM = findRestaurantArea("west-des-moines")!;
const NO_CITY = { city: null, location: "1111 Locust St, Des Moines, IA 50309" };

describe("restaurantInArea", () => {
  it("counts a Des Moines address with no city as Des Moines", () => {
    expect(restaurantInArea(NO_CITY, DSM)).toBe(true);
    expect(restaurantInArea({ city: "des moines", location: null }, DSM)).toBe(true);
  });

  it("does not count West Des Moines as Des Moines", () => {
    const west = { city: null, location: "5010 Mills Civic Pkwy, West Des Moines, IA 50265" };
    expect(restaurantInArea(west, DSM)).toBe(false);
    expect(restaurantInArea(west, WDM)).toBe(true);
  });

  it("the city column wins over the address", () => {
    expect(restaurantInArea({ city: "Clive", location: "1 Main St, Des Moines, IA 50309" }, DSM)).toBe(false);
  });

  it("a district is its box, so a place with no coordinates is in none", () => {
    const village = findRestaurantArea("east-village")!;
    expect(restaurantInArea({ latitude: 41.59, longitude: -93.61 }, village)).toBe(true);
    expect(restaurantInArea({ city: "Des Moines" }, village)).toBe(false);
  });
});

describe("restaurantAreaOrFilter", () => {
  it("gives every area a filter, and Des Moines the address fallback", () => {
    for (const area of RESTAURANT_AREAS) expect(restaurantAreaOrFilter(area)).toBeTruthy();
    expect(restaurantAreaOrFilter(DSM)).toBe(
      'city.ilike.Des Moines,and(city.is.null,or(location.ilike."%, Des Moines",location.ilike."%, Des Moines, IA%",location.ilike."%, Des Moines, Iowa%"))',
    );
  });
});

it("reads an old ?city= value as an area when it names one", () => {
  expect(restaurantAreaForCity(" ankeny ")?.slug).toBe("ankeny");
  expect(restaurantAreaForCity("Norwalk")).toBeUndefined();
  expect(restaurantAreaForCity("Ingersoll")).toBeUndefined();
  expect(restaurantAreaForCity("")).toBeUndefined();
});

it("the events rule for Des Moines is unchanged: city only", () => {
  const events = findEventArea("des-moines")!;
  expect(eventAreaOrFilter(events)).toBeNull();
  expect(eventInArea(NO_CITY, events)).toBe(false);
  expect(EVENT_AREAS.find((a) => a.slug === "des-moines")).toEqual({
    slug: "des-moines",
    label: "Des Moines",
    kind: "city",
    city: "Des Moines",
  });
});

import { assertEquals, assertStringIncludes } from "jsr:@std/assert@1";
import {
  HOTEL_AFFILIATE_PROGRAMMES,
  hotelAffiliateProgramme,
  hotelAffiliateUrl,
  impactDestination,
  isBrandOnlyAffiliateLink,
} from "./hotelAffiliates.ts";

const FULL = "https://hilton.ijrn.net/c/111/222/333";
const PAGE = "https://www.hilton.com/en/hotels/dsmdihh-hilton-des-moines-downtown/";
const hilton = { brand_parent: "Hilton", website: PAGE };
const set = (link: string) => () => link;

Deno.test("a full tracking link carries the hotel's own page, encoded", () => {
  const result = hotelAffiliateUrl(hilton, set(FULL));
  const url = result.url;
  assertEquals("provider" in result && result.provider, "hilton.com");
  assertEquals(url, `${FULL}?subId1=stay&u=${encodeURIComponent(PAGE)}`);
  assertEquals(impactDestination(url), PAGE);
  assertEquals(isBrandOnlyAffiliateLink(url), false);
});

Deno.test("a destination with its own query survives the round trip", () => {
  const website = "https://www.choicehotels.com/iowa/ankeny/quality-inn-hotels/ia182?a=1&b=2";
  const { url } = hotelAffiliateUrl({ brand_parent: "Choice Hotels", website }, set(FULL));
  assertEquals(impactDestination(url), website);
});

Deno.test("no secret, a short link or a wrong scheme builds nothing", () => {
  assertEquals(hotelAffiliateUrl(hilton, () => undefined).url, null);
  for (const p of HOTEL_AFFILIATE_PROGRAMMES) {
    assertEquals(hotelAffiliateUrl(hilton, set(p.brandLink)).url, null);
    assertEquals(isBrandOnlyAffiliateLink(p.brandLink), true);
  }
  assertEquals(hotelAffiliateUrl(hilton, set(FULL.replace("https", "http"))).url, null);
  assertStringIncludes(hotelAffiliateUrl(hilton, () => undefined).reason!, "HOTEL_IMPACT_LINK_HILTON");
});

Deno.test("a full link with no destination is brand-only", () => {
  assertEquals(isBrandOnlyAffiliateLink(FULL), true);
});

Deno.test("only the brand's own site can be a destination", () => {
  for (const website of [
    "https://www.woodspring.com/wsankeny",
    "https://hilton.com.evil.example/x",
    "https://nothilton.com/x",
    null,
  ]) {
    assertEquals(hotelAffiliateUrl({ brand_parent: "Hilton", website }, set(FULL)).url, null);
  }
});

Deno.test("every brand_parent spelling in production maps to its programme", () => {
  const id = (b: string | null) => hotelAffiliateProgramme(b)?.id ?? null;
  assertEquals(id("Choice Hotels (Radisson Americas)"), "choice");
  assertEquals(id("Choice Hotels"), "choice");
  assertEquals(id("Marriott International"), "marriott");
  assertEquals(id("IHG"), "ihg");
  for (const other of ["Independent", "Wyndham", "HOA Hotels LLC", "", null]) assertEquals(id(other), null);
});

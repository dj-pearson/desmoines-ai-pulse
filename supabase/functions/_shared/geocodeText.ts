/**
 * Address text to coordinates, through OpenStreetMap's Nominatim.
 *
 * WEB-BE-088. This took the first hit in the world. "Pleasant Hill" is a Des
 * Moines suburb and a town in California; "208 Third St., Des Moines, IA" has
 * its closest match in Burlington, which is in Des Moines County. Three
 * restaurants were stored in Washington, California and southeast Iowa that
 * way, and data-quality-heal would have written the next one.
 *
 * Now a hit in central Iowa wins. A hit anywhere else counts only when the
 * text names that town, and its state too outside Iowa. Otherwise there is no
 * answer, which the callers already handle (the nightly job flags the row for
 * a person after three tries).
 */
const NOMINATIM_API = "https://nominatim.openstreetmap.org/search";
const APP_USER_AGENT = "DesMoinesInsider/1.0 (https://desmoinesinsider.com; mailto:admin@desmoinesinsider.com)";

/** The metro and its day trips: Boone and Ames to Winterset and Knoxville. */
const CENTRAL_IOWA = { minLat: 41.1, maxLat: 42.2, minLng: -94.4, maxLng: -92.9 };

export interface NominatimHit {
  lat: string;
  lon: string;
  address?: Record<string, string>;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether the text names the hit's town, followed by its state outside Iowa. */
function namesTownOf(text: string, address: Record<string, string> = {}): boolean {
  const town = address.city ?? address.town ?? address.village ?? address.hamlet;
  if (!town || !address.state) return false;
  if (address.state === "Iowa") return new RegExp(`\\b${escapeRe(town)}\\b`, "i").test(text);
  const code = (address["ISO3166-2-lvl4"] ?? "").replace(/^US-/, "");
  const states = [address.state, code].filter(Boolean).map(escapeRe).join("|");
  return new RegExp(`\\b${escapeRe(town)}[\\s,]+(${states})\\b`, "i").test(text);
}

/** The hit to use for this text, or null when none of them is the place it names. */
export function pickHit(text: string, hits: NominatimHit[]): { latitude: number; longitude: number } | null {
  const at = (h: NominatimHit) => ({ latitude: parseFloat(h.lat), longitude: parseFloat(h.lon) });
  const local = hits.find((h) => {
    const { latitude, longitude } = at(h);
    return latitude >= CENTRAL_IOWA.minLat && latitude <= CENTRAL_IOWA.maxLat &&
      longitude >= CENTRAL_IOWA.minLng && longitude <= CENTRAL_IOWA.maxLng;
  });
  const hit = local ?? hits.find((h) => namesTownOf(text, h.address));
  return hit ? at(hit) : null;
}

/** The address as given, then without its suite, then without zip and country too. */
function variants(location: string): string[] {
  const tidy = (s: string) => s.replace(/\s+/g, " ").trim();
  const noSuite = tidy(location.replace(/\b(Suite|Ste|Unit|#)\s*[\w\-#]*\b/gi, ""));
  return [...new Set([
    location,
    noSuite,
    tidy(noSuite.replace(/,?\s*\d{5}(-\d{4})?\s*,?\s*USA\s*$/i, "")),
    // "Greenwood Park, 4500 Grand Ave": the address without the park's name.
    /Park|Playground/.test(location) ? tidy(location.replace(/^[^,]+,\s*/, "")) : "",
  ])].filter(Boolean);
}

export async function geocodeText(
  location: string,
  { fetchFn = fetch, pauseMs = 500 }: { fetchFn?: typeof fetch; pauseMs?: number } = {},
): Promise<{ latitude: number; longitude: number } | null> {
  const { minLat, maxLat, minLng, maxLng } = CENTRAL_IOWA;
  for (const [i, q] of variants(location).entries()) {
    // Nominatim's usage policy asks for a pause between requests.
    if (i > 0) await new Promise((resolve) => setTimeout(resolve, pauseMs));
    const url = new URL(NOMINATIM_API);
    url.search = new URLSearchParams({
      q,
      format: "json",
      limit: "5",
      addressdetails: "1",
      countrycodes: "us",
      viewbox: `${minLng},${maxLat},${maxLng},${minLat}`, // a preference, not a limit
    }).toString();
    const response = await fetchFn(url, { headers: { "User-Agent": APP_USER_AGENT } });
    if (!response.ok) {
      console.error(`Nominatim request failed: ${response.status}`);
      continue;
    }
    const hits = await response.json();
    // The whole address decides, not the shortened variant that was sent.
    const found = pickHit(location, Array.isArray(hits) ? hits : []);
    if (found) return found;
  }
  return null;
}

/**
 * Which stored restaurant a scraped opening is about, if any (WEB-BE-088).
 *
 * The check used to compare the first comma segment of `location` on both
 * sides. An article gives "Ankeny, IA"; enrichment later rewrites the stored
 * row to "1615 SW Main St, Ankeny, IA 50023, USA", whose first segment is a
 * street, so the next run found no match and inserted the place again.
 *
 * Identity is now the normalised name. A second location is kept apart only
 * when the scrape names a suburb the stored row is not in. A scrape that says
 * "Des Moines" matches a stored suburb row, because articles use it for the
 * whole metro. Scraped articles carry no Google place id, so there is none to
 * compare; restaurant-discovery finds branches by place id.
 */
import { normalizePlaceName } from "../_shared/placeLookup.ts";

export interface MatchableRow {
  name: string;
  location: string | null;
  city?: string | null;
  is_merged?: boolean | null;
}

const SUBURBS = [
  "west des moines", "windsor heights", "pleasant hill", "prairie city", "polk city", "de soto",
  "ankeny", "urbandale", "johnston", "altoona", "clive", "waukee", "grimes", "norwalk", "bondurant",
  "indianola", "adel", "winterset", "ames", "carlisle", "cumming", "mitchellville", "granger",
  "colfax", "van meter", "dallas center", "huxley", "nevada", "boone", "perry", "newton",
];

/** The metro town a location names: a suburb, "des moines", or null when neither. */
export function townIn(text: string | null | undefined): string | null {
  // Commas become a break the space-separated names below cannot span.
  const t = ` ${(text ?? "").toLowerCase().replace(/[^a-z0-9]+/g, (s) => (s.includes(",") ? " , " : " "))} `;
  // The last mention wins: "Adel Ave, Ankeny, IA" is in Ankeny.
  let best: string | null = null;
  let at = -1;
  for (const town of [...SUBURBS, "des moines"]) {
    const i = t.lastIndexOf(` ${town} `);
    const end = i + town.length;
    // On a tie at the end, the longer name: "west des moines" over "des moines".
    if (i >= 0 && (end > at || (end === at && town.length > (best?.length ?? 0)))) {
      best = town;
      at = end;
    }
  }
  return best;
}

export function findExistingOpening<T extends MatchableRow>(
  rows: readonly T[],
  scraped: { name?: string | null; location?: string | null },
): T | null {
  const key = normalizePlaceName(scraped.name ?? "");
  if (!key) return null;
  const sameName = rows.filter((r) => normalizePlaceName(r.name ?? "") === key);
  // A merged duplicate still proves the place is stored, but a live row is the
  // better one to update.
  sameName.sort((a, b) => Number(a.is_merged === true) - Number(b.is_merged === true));

  const wanted = townIn(scraped.location);
  const townOf = (r: T) => townIn(r.location) ?? townIn(r.city);
  const sameTown = sameName.find((r) => townOf(r) === wanted);
  if (sameTown) return sameTown;
  if (wanted === null || wanted === "des moines") return sameName[0] ?? null;
  return sameName.find((r) => townOf(r) === null) ?? null;
}

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { DIETS } from "../useDietaryRestaurants";

/**
 * The Android Dining diet filter is what a shared /restaurants/dietary/<diet>
 * link opens, so its keyword table has to be the one that page uses, as
 * iosDietaryParity.test.ts holds iOS to. Kotlin can't import this file, so
 * this reads the Kotlin source. If the enum is rewritten into another shape
 * the parse finds nothing and the test fails rather than passing on nothing.
 */

const DIET_FILE = "android/app/src/main/java/com/desmoines/aipulse/data/model/RestaurantDiet.kt";

/** `VEGAN("vegan", "Mentions vegan", listOf("vegan", ...)),` per entry. */
function androidDiets(): { id: string; label: string; keywords: string[] }[] {
  const src = readFileSync(DIET_FILE, "utf8");
  return [...src.matchAll(/^\s+[A-Z_]+\("([^"]+)", "([^"]+)", listOf\(([^)]*)\)\)[,;]/gm)].map((m) => ({
    id: m[1],
    label: m[2],
    keywords: [...m[3].matchAll(/"([^"]*)"/g)].map((k) => k[1]),
  }));
}

describe("Android Dining diets match the web's DIETS", () => {
  it("has the same ids and keywords, in the web's order", () => {
    expect(androidDiets().map(({ id, keywords }) => ({ id, keywords }))).toEqual(
      DIETS.map((d) => ({ id: d.id, keywords: [...d.keywords] })),
    );
  });

  it("labels each one as a mention, not a verified claim", () => {
    expect(androidDiets().map((d) => d.label.toLowerCase())).toEqual(
      DIETS.map((d) => `mentions ${d.label.toLowerCase()}`),
    );
  });
});

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { FREE_PRICE_FILTER, PRICE_NOT_LISTED } from "@/lib/eventPrice";

/** Android's port of eventPrice.ts sends the same filter and shows the same label. */
const kotlin = readFileSync(
  resolve(process.cwd(), "android/app/src/main/java/com/desmoines/aipulse/util/EventPrice.kt"),
  "utf8",
);
const constant = (name: string) => new RegExp(`const val ${name} = "([^"]+)"`).exec(kotlin)?.[1];

describe("Android EventPrice", () => {
  it("carries the web filter's nonzero-amount pattern", () => {
    expect(FREE_PRICE_FILTER).toBe(
      `and(price.ilike.%free%,price.not.match.${constant("NONZERO_AMOUNT")}),price.eq.$0,price.eq.0`,
    );
  });

  it("uses the same words for a missing price", () => {
    expect(constant("NOT_LISTED")).toBe(PRICE_NOT_LISTED);
  });
});

import { assertEquals } from "jsr:@std/assert@1";
import data from "./eventEndDateRule.json" with { type: "json" };
import { END_DATE_RULE, keepsEndDate, runsAsOneEvent } from "./eventEndDateRule.ts";

// The same vectors crawlers/test_event_detail.py runs against the Python port.
for (const c of data.cases) {
  Deno.test(`end-date rule: ${c.name}`, () => {
    assertEquals(keepsEndDate(c.spanDays, c.title, c.category, c.description ?? ""), c.keep);
  });
}

for (const c of data.runCases) {
  Deno.test(`one-run rule: ${c.name}`, () => {
    assertEquals(runsAsOneEvent(c.spanDays, c.title, c.category, c.description), c.run);
  });
}

Deno.test("end-date rule: the cases exercise both outcomes", () => {
  const keeps = data.cases.map((c) => c.keep);
  assertEquals(keeps.includes(true) && keeps.includes(false), true);
});

Deno.test("end-date rule: a wider maxSpanDays changes the verdict (counter-assertion)", () => {
  const trivia = ["Geeks Who Drink Trivia Night", "Entertainment", "Recurring weekly on Thursday."] as const;
  assertEquals(keepsEndDate(721, ...trivia), false);
  assertEquals(keepsEndDate(721, ...trivia, { ...END_DATE_RULE, maxSpanDays: 10000 }), true);
});

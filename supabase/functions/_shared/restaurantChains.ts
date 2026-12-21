/**
 * Chains the restaurant searches never propose. Shared by the admin search
 * (search-new-restaurants) and the weekly restaurant-discovery run.
 *
 * Matched from the start of a word with apostrophes removed. The list used to
 * be compared as typed, so "wendys" and "arbys" never matched "Wendy's" and
 * "Arby's", while "sonic" would have matched "Masonic".
 */
const CHAINS = [
  "mcdonald", "burger king", "kfc", "taco bell", "subway", "pizza hut", "domino", "papa john",
  "wendys", "arbys", "dairy queen", "sonic", "popeyes", "chipotle", "panera", "jimmy john",
  "starbucks", "dunkin", "caseys", "kwik trip", "hy-vee", "walmart", "target",
];

export function isExcludedChain(name: string | null | undefined): boolean {
  const n = ` ${(name ?? "").toLowerCase().replace(/['\u2018\u2019]/g, "")}`;
  return CHAINS.some((chain) => n.includes(` ${chain}`));
}

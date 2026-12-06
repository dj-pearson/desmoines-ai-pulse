#!/usr/bin/env node
/**
 * Offline checks for the mobile model-key readers (AND-AUDIT-047 AC4).
 *
 *   node scripts/__tests__/mobile-model-keys.test.mjs
 *
 * The readers feed a merge gate, so both directions matter: a key read that is
 * not there blocks a correct change, and a key missed lets the next
 * business_hours through. The comment case is not hypothetical: the first
 * version stripped comments with a regex, cut "https://..." at the //, and read
 * no CodingKeys at all from Restaurant.swift.
 */
import { kotlinModelKeys, swiftCodingKeys, migrationAddedColumns } from '../lib/mobileModelKeys.mjs';

let failures = 0;
const check = (name, cond, detail = '') => {
  if (cond) {
    console.log(`  ok    ${name}`);
  } else {
    failures++;
    console.log(`  FAIL  ${name}${detail ? `  -> ${detail}` : ''}`);
  }
};
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

console.log('kotlinModelKeys');
{
  const src = `
@Serializable
data class Restaurant(
    val id: String,
    val name: String,
    /** Structured hours (see "periods"), e.g. https://example.com/a(b). */
    @SerialName("hours_json") val hoursJson: StoredHours? = null,
    // @SerialName("business_hours") val old: String? = null,
    @SerialName("tags") val tags: Map<String, List<Int>> = emptyMap(),
    @Transient val cached: String? = null,
    val onTap: (String, Int) -> Unit = { _, _ -> },
) {
    val label: String get() = name
}`;
  const keys = kotlinModelKeys(src, 'Restaurant');
  check(
    'SerialName wins, bare names are keys, comments/@Transient/generics/lambdas are not',
    eq(keys, ['id', 'name', 'hours_json', 'tags', 'onTap']),
    JSON.stringify(keys),
  );
  check('a class that is not there is null, not []', kotlinModelKeys(src, 'Event') === null);
  check(
    'a prefix of another class name does not match',
    kotlinModelKeys('data class RestaurantHours(val a: Int)', 'Restaurant') === null,
  );
}

console.log('swiftCodingKeys');
{
  const src = `
struct Restaurant: Codable {
    let id: String
    var website: String?   // a comment
    static let base = "https://desmoinesinsider.com/{"
    var label: String { rating > 4 ? "top" : "\\(name)" }
    struct Period: Codable {
        enum CodingKeys: String, CodingKey { case open = "nested_only" }
    }
    enum CodingKeys: String, CodingKey {
        case id, name, website
        case hoursJson = "hours_json"
        case \`default\`
    }
}
struct Plain: Codable { let a: Int }`;
  const keys = swiftCodingKeys(src, 'Restaurant');
  check(
    'raw values win, grouped cases split, a nested struct enum is skipped, a URL string is not a comment',
    eq(keys, ['id', 'name', 'website', 'hours_json', 'default']),
    JSON.stringify(keys),
  );
  check('a struct with synthesized keys is null', swiftCodingKeys(src, 'Plain') === null);
  check('a struct that is not there is null', swiftCodingKeys(src, 'Event') === null);
}

console.log('migrationAddedColumns');
{
  const sql = `
-- ALTER TABLE public.restaurants ADD COLUMN commented_out text;
ALTER TABLE public.restaurants ADD COLUMN IF NOT EXISTS hours_json jsonb;
ALTER TABLE public.restaurants
  ADD COLUMN IF NOT EXISTS reservable BOOLEAN,
  ADD COLUMN google_maps_uri TEXT;
ALTER TABLE events ADD CONSTRAINT c CHECK (x > 0);
CREATE TABLE public.other (id uuid);`;
  const cols = migrationAddedColumns(sql);
  check(
    'one-line and multi-column ALTERs, comments and constraints ignored',
    eq(cols, ['restaurants.hours_json', 'restaurants.reservable', 'restaurants.google_maps_uri']),
    JSON.stringify(cols),
  );
}

if (failures > 0) {
  console.error(`\n${failures} failure(s).`);
  process.exit(1);
}
console.log('\nall passed');

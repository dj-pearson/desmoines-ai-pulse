/**
 * Stored upcoming events take a known venue's coordinates (WEB-BE-083).
 *
 *   deno test --allow-read supabase/functions/_tests/known-venue-fill.test.ts
 */
import { strict as assert } from 'node:assert';
import { clearKnownVenuesCache, fillCoordinatesFromKnownVenues, findKnownVenue } from '../_shared/knownVenues.ts';

type Row = Record<string, unknown>;

/** Just enough PostgREST to run the fill: it applies the filters it is given. */
function fakeDb(tables: Record<string, Row[]>, failing: string[] = []) {
  const from = (table: string) => {
    let rows = tables[table];
    let patch: Row | null = null;
    const chain = {
      select: () => chain,
      order: () => chain,
      limit: () => chain,
      update: (p: Row) => (patch = p, chain),
      eq: (c: string, v: unknown) => (rows = rows.filter((r) => r[c] === v), chain),
      is: (c: string, v: unknown) => (rows = rows.filter((r) => r[c] === v), chain),
      gte: (c: string, v: string) => (rows = rows.filter((r) => String(r[c]) >= v), chain),
      in: (c: string, v: unknown[]) => (rows = rows.filter((r) => v.includes(r[c])), chain),
      then: (resolve: (r: unknown) => unknown) => {
        if (failing.includes(table)) return resolve({ data: null, error: { message: 'boom' } });
        const data = rows.map((r) => ({ ...r }));
        if (patch) for (const r of rows) Object.assign(r, patch);
        return resolve({ data, error: null });
      },
    };
    return chain;
  };
  return { from };
}

const NOW = new Date('2099-01-01T00:00:00Z');
const LATER = '2099-02-01T00:00:00Z';
const venue = (name: string, aliases: string[] = [], latitude: number | null = 41.5, longitude: number | null = -93.6) =>
  ({ name, aliases, latitude, longitude, is_active: true });
const event = (id: string, venueText: string | null, extra: Row = {}) =>
  ({ id, venue: venueText, latitude: null, longitude: null, date: LATER, ...extra });

/** The rows the migrations add, with the aliases already in production. */
async function migratedVenues() {
  const read = (file: string) =>
    Deno.readTextFile(new URL(`../../migrations/${file}`, import.meta.url));
  const unquote = (s: string) => s.slice(1, -1).replaceAll("''", "'");
  const strings = (s: string) => (s.match(/'(?:[^']|'')*'/g) ?? []).map(unquote);

  const added = [...(await read('20261222120010_known_venues_missing_upcoming.sql')).matchAll(
    /^ {2}\(('(?:[^']|'')*'), ARRAY\[(.*?)\], .*?, (\d+\.\d+), (-\d+\.\d+), '/gm,
  )].map((m) => venue(unquote(m[1]), strings(m[2]), Number(m[3]), Number(m[4])));

  const existing = [
    venue('Funny Bone Comedy Club', ['Funny Bone', 'Funny Bone West Des Moines', 'Des Moines Funny Bone']),
    venue("Wooly's", ['Woolys', "Wooly's Des Moines"]),
    venue('Temple Theater', ['The Temple', 'Temple for Performing Arts']),
    venue('Civic Center of Greater Des Moines', ['DMCC', 'Des Moines Civic Center', 'Civic Center']),
    venue('MidAmerican Energy Stage', ['MidAmerican Stage']),
    venue('Blank Park Zoo', ['Blank Park']),
  ];
  const seatgeek = await read('20261221050010_seatgeek_venue_aliases.sql');
  for (const [, name, alias] of seatgeek.matchAll(/^ {2}\(('(?:[^']|'')*'), ('(?:[^']|'')*')\)/gm)) {
    existing.find((v) => v.name === unquote(name))!.aliases.push(unquote(alias));
  }
  return { added, all: [...existing, ...added] };
}

Deno.test('fills a flagged upcoming row, spacing and all, and nothing else', async () => {
  const events = [
    event('zoo', 'Blank Park  Zoo ', { needs_manual_verification: true, heal_attempts: 3 }),
    event('unknown', 'Somewhere Else'),
    event('none', null, { location: 'Blank Park Zoo' }),
    event('past', 'Blank Park Zoo', { date: '2098-12-01T00:00:00Z' }),
    event('placed', 'Blank Park Zoo', { latitude: 1, longitude: 2 }),
    event('pinless', 'Half Listed Hall'),
  ];
  clearKnownVenuesCache();
  const db = fakeDb({ events, known_venues: [venue('Blank Park Zoo', [], 41.52, -93.62), venue('Half Listed Hall', [], 41.5, null)] });
  assert.deepEqual(await fillCoordinatesFromKnownVenues(db, NOW), { missing: 4, filled: 1 });
  const at = Object.fromEntries(events.map((e) => [e.id, [e.latitude, e.longitude]]));
  assert.deepEqual(at, {
    zoo: [41.52, -93.62],
    unknown: [null, null],
    none: [null, null],
    past: [null, null],
    placed: [1, 2],
    pinless: [null, null],
  });
});

Deno.test('more events than one request holds are all filled', async () => {
  const events = Array.from({ length: 230 }, (_, i) => event(`e${i}`, 'Blank Park Zoo'));
  clearKnownVenuesCache();
  const db = fakeDb({ events, known_venues: [venue('Blank Park Zoo')] });
  assert.equal((await fillCoordinatesFromKnownVenues(db, NOW)).filled, 230);
});

Deno.test('a read that failed is an error, not a run that found nothing', async () => {
  for (const table of ['events', 'known_venues']) {
    clearKnownVenuesCache();
    const db = fakeDb({ events: [event('a', 'Blank Park Zoo')], known_venues: [venue('Blank Park Zoo')] }, [table]);
    await assert.rejects(() => fillCoordinatesFromKnownVenues(db, NOW), new RegExp(table === 'events' ? 'upcoming events' : table));
  }
});

Deno.test('the venue strings production holds resolve to the right venue', async () => {
  const { added, all } = await migratedVenues();
  assert.equal(added.length, 11, 'every row of the migration was parsed');
  clearKnownVenuesCache();
  const db = fakeDb({ known_venues: all });
  // Left: events.venue as stored 2026-12-22. null: must stay unmatched.
  const expected: Record<string, string | null> = {
    'Hilton Coliseum': 'Hilton Coliseum',
    'The MidAmerican Energy Company RecPlex': 'MidAmerican Energy Company RecPlex',
    'Stoner Theater at Des Moines Performing Arts': 'Stoner Theater',
    'Des Moines Performing Arts Stoner Theater': 'Stoner Theater',
    'Stephens Auditorium': 'Stephens Auditorium',
    'Funny Bone - Des Moines': 'Funny Bone Comedy Club',
    "Wooly's - Des Moines": "Wooly's",
    'Temple Theater at Des Moines Performing Arts': 'Temple Theater',
    'Blank Park Zoo ': 'Blank Park Zoo',
    'Veterans Auditorium (IA)': 'Community Choice Credit Union Convention Center',
    'Flix Brewhouse Des Moines': 'Flix Brewhouse',
    'Hilton Garden Inn West Des Moines': null,
    'The Rewind West Des Moines, Tapestry Collection by Hilton': null,
    'Staplin Performing Arts Center': null,
    'Des Moines Buccaneers Hockey @ RecPlex': null,
    'The RecPlex': null,
    // Cities. "Des Moines" is over half of the alias "Wooly's Des Moines".
    'Des Moines': null,
    'West Des Moines': null,
    'Des Moines, IA': null,
    Pella: null,
  };
  for (const [text, name] of Object.entries(expected)) {
    assert.equal((await findKnownVenue(db, text))?.name ?? null, name, text);
  }
});

Deno.test('the nightly job fills from known venues before it geocodes', async () => {
  const src = await Deno.readTextFile(new URL('../data-quality-heal/index.ts', import.meta.url));
  const fill = src.indexOf('await fillCoordinatesFromKnownVenues(supabase)');
  assert.ok(fill > 0 && fill < src.indexOf('/functions/v1/geocode-location'));
});

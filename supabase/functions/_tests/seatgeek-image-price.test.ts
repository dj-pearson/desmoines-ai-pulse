/**
 * What a SeatGeek event brings to the row: no artwork, and a real price when
 * the API sends one (WEB-BE-084).
 *
 * Run with:
 *   deno test --allow-read --allow-env supabase/functions/_tests/seatgeek-image-price.test.ts
 *
 * node:assert rather than std/assert deliberately: it needs no network.
 */

import { strict as assert } from 'node:assert';
import { seatgeekAdapter, seatgeekPrice, toAdapterEvent } from '../_shared/domain-adapters/seatgeek.ts';
import { fillMissingPrice } from '../_shared/eventPriceFill.ts';
import { createDedupIndex } from '../_shared/eventDedup.ts';
import {
  imageChoice,
  mayStoreSourceImage,
  resetVenueImageCache,
  resolveEventImage,
  venueImageForVenueText,
  type VenueImageRow,
} from '../_shared/venueImage.ts';
import { parseEventPrice } from '../../../src/lib/eventOffers.ts';

const LISTING = 'https://seatgeek.com/some-act-tickets/1';
const ARTWORK = 'https://seatgeek.com/images/performers-landscape/some-act/1/huge.jpg';
const FUNNY_BONE = 'https://media.example/venues/funny-bone.webp';

/** An API event. Typed loosely so it can carry the performer image we refuse. */
const sgEvent = (stats?: Record<string, unknown>) => ({
  title: 'Some Act',
  datetime_local: '2099-10-04T19:30:00',
  url: LISTING,
  venue: { name: 'Funny Bone - Des Moines', city: 'West Des Moines', state: 'IA' },
  performers: [{ name: 'Some Act', image: ARTWORK }],
  stats,
});

function fakeClient(rows: VenueImageRow[]) {
  const q = { select: () => q, not: () => Promise.resolve({ data: rows, error: null }) };
  return { from: () => q };
}

Deno.test('the adapter does not hand on SeatGeek artwork', () => {
  assert.equal(toAdapterEvent(sgEvent())?.image_url, null);
});

Deno.test('SeatGeek artwork from any path is refused, and the venue image is not', async () => {
  resetVenueImageCache();
  const args = { sourceUrl: LISTING, venueText: 'Funny Bone Comedy Club', scrapedImageUrl: ARTWORK };
  const bare = await resolveEventImage(fakeClient([]), args);
  assert.deepEqual(bare, { imageUrl: null, skipFetch: false, venueName: null });
  assert.equal(imageChoice(bare, bare.imageUrl), 'none');

  resetVenueImageCache();
  const venue = { name: 'Funny Bone Comedy Club', aliases: [], image_url: FUNNY_BONE };
  const filled = await resolveEventImage(fakeClient([venue]), args);
  assert.equal(filled.imageUrl, FUNNY_BONE);
  assert.equal(imageChoice(filled, filled.imageUrl), 'venue_default');
  assert.equal(imageChoice({ skipFetch: false }, 'https://media.example/x.jpg'), 'source_image');
});

Deno.test('only SeatGeek hosts are refused', () => {
  assert.equal(mayStoreSourceImage('https://seatgeekimages.com/x.jpg'), false);
  assert.equal(mayStoreSourceImage('https://www.etix.com/x', ARTWORK), false);
  assert.equal(mayStoreSourceImage('https://notseatgeek.com/x.jpg'), true);
  assert.equal(mayStoreSourceImage('https://www.catchdesmoines.com/x.jpg', null, 'not a url'), true);
});

Deno.test('the migration gives SeatGeek venue names the known venue and its image', async () => {
  const sql = await Deno.readTextFile(
    new URL('../../migrations/20261221050010_seatgeek_venue_aliases.sql', import.meta.url),
  );
  const pairs = [...sql.matchAll(/\('((?:[^']|'')+)', '((?:[^']|'')+)'\)/g)]
    .map((m) => [m[1].replaceAll("''", "'"), m[2].replaceAll("''", "'")]);
  assert.equal(pairs.length, 3);
  for (const [name, alias] of pairs) {
    const row = (aliases: string[]) => [{ name, aliases, image_url: FUNNY_BONE }];
    assert.equal(venueImageForVenueText(alias, row([])), null, `${alias} already matched`);
    assert.equal(venueImageForVenueText(alias, row([alias]))?.venueName, name);
  }
});

Deno.test('an alias that renames the venue does not duplicate the stored event', () => {
  const stored = { id: 'a', title: 'Some Act', date: '2099-10-05T00:30:00Z', venue: 'Funny Bone - Des Moines', source_url: LISTING };
  const verdict = createDedupIndex([stored]).find({
    title: 'Some Act', date: new Date(stored.date), venue: 'Funny Bone Comedy Club', source_url: LISTING,
  });
  assert.equal(verdict.existingEvent?.id, 'a');
});

Deno.test('the price is a range, a floor, or unknown', () => {
  assert.equal(seatgeekPrice({ lowest_price: 35, highest_price: 120.5 }), '$35 - $120.50');
  assert.equal(seatgeekPrice({ lowest_price: 35, highest_price: 35 }), 'From $35');
  assert.equal(seatgeekPrice({ lowest_price: 35, highest_price: null }), 'From $35');
  // Zero means no listings. "From $0" would put price_min = 0 on the row.
  for (const none of [undefined, null, {}, { lowest_price: null }, { lowest_price: 0, highest_price: 0 }]) {
    assert.equal(seatgeekPrice(none), 'See website');
  }
});

Deno.test('the site reads those prices back as the amounts they name', () => {
  assert.deepEqual(parseEventPrice(seatgeekPrice({ lowest_price: 35, highest_price: 120 })), {
    kind: 'range', low: '35', high: '120', free: false,
  });
  assert.deepEqual(parseEventPrice(seatgeekPrice({ lowest_price: 35 })), { kind: 'range', low: '35', free: false });
  assert.equal(parseEventPrice(seatgeekPrice(null)).kind, 'unknown');
});

Deno.test('a later price fills a missing one and never replaces a stated one', () => {
  const incoming = { price: '$35 - $120', source_url: LISTING };
  const fill = (price: string | null, source_url = LISTING) => fillMissingPrice({ price, source_url }, incoming);
  assert.equal(fill('See website'), '$35 - $120');
  assert.equal(fill(null), '$35 - $120');
  assert.equal(fill('  '), '$35 - $120');
  for (const stated of ['Free', '$25', 'On sale soon']) assert.equal(fill(stated), null, stated);
  // A resale floor does not belong on the venue's own listing.
  assert.equal(fill('See website', 'https://hoytsherman.org/event/x'), null);
  assert.equal(fillMissingPrice({ price: null, source_url: LISTING }, { price: 'Varies', source_url: LISTING }), null);
});

Deno.test('a run reports how many events had a price and which fields came back', async () => {
  const realFetch = globalThis.fetch;
  const hadId = Deno.env.get('SEATGEEK_CLIENT_ID');
  Deno.env.set('SEATGEEK_CLIENT_ID', 'test');
  const events = [sgEvent({ lowest_price: 20, listing_count: 3 }), sgEvent({ listing_count: 0 }), sgEvent()];
  globalThis.fetch = () => Promise.resolve(new Response(JSON.stringify({ events })));
  try {
    const run = await seatgeekAdapter.fetch(LISTING, 'events');
    assert.deepEqual(run.priceReport, { events: 3, withPrice: 1, statsKeys: ['listing_count', 'lowest_price'] });
  } finally {
    globalThis.fetch = realFetch;
    if (hadId === undefined) Deno.env.delete('SEATGEEK_CLIENT_ID');
    else Deno.env.set('SEATGEEK_CLIENT_ID', hadId);
  }
});

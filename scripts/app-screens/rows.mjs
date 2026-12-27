/**
 * The rows behind the app screenshots.
 *
 * Every business, venue and event here is made up; the neighborhoods and
 * coordinates are real so the map and the area filters have something to show.
 * Every date is worked out from `now`, because a literal date turns a full
 * screen into an empty one the day it passes (tests/support/fixtureBackend.ts
 * tells that story).
 *
 * Text is deliberately uneven: a two-line title, a missing price, a place with
 * no photo. Screens built from twelve identical rows hide the layouts that break.
 */
import { readFileSync } from 'node:fs';

const TYPES = new URL('../../src/integrations/supabase/types.ts', import.meta.url);

/**
 * Every column of a table set to null, read from the generated types. A row has
 * to be the shape the query asks for: a missing key is a decode failure in both
 * apps, which looks exactly like the backend being down.
 */
function nullRow(table) {
  nullRow.source ??= readFileSync(TYPES, 'utf8');
  const start = nullRow.source.search(new RegExp(`^      ${table}: \\{\\n        Row: \\{`, 'm'));
  if (start < 0) return {};
  const block = nullRow.source.slice(start, nullRow.source.indexOf('\n        }', start));
  return Object.fromEntries([...block.matchAll(/^ {10}(\w+): /gm)].map((m) => [m[1], null]));
}

const full = (table, rows) => rows.map((row) => ({ ...nullRow(table), ...row }));
const id = (kind, n) => `${kind}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export const USER = {
  id: 'a0000000-0000-4000-8000-000000000001',
  email: 'casey.fixture@example.com',
  password: 'Fixture-password-1',
};

const DAY = 86_400_000;
const ZONE = 'America/Chicago';

/** Milliseconds to add to a UTC instant to read it as Central wall time. */
function zoneOffset(at) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: ZONE, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(at).map((p) => [p.type, p.value]),
  );
  const wall = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return wall - Math.floor(at.getTime() / 1000) * 1000;
}

/** The instant of `hour`:`minute` Central time, `days` after the Central day of `now`. */
export function central(now, days, hour, minute = 0) {
  const local = new Date(now.getTime() + zoneOffset(now) + days * DAY);
  const wall = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), hour, minute);
  const guess = new Date(wall - zoneOffset(now));
  return new Date(wall - zoneOffset(guess));
}

const iso = (date) => date.toISOString().replace(/\.\d{3}Z$/, '+00:00');
const centralDay = (date) => new Date(date.getTime() + zoneOffset(date)).toISOString().slice(0, 10);

/** Days from today to the coming Saturday; 0 on a Saturday, 6 on a Sunday. */
const daysToSaturday = (now) => (6 - new Date(now.getTime() + zoneOffset(now)).getUTCDay() + 7) % 7;

export function buildRows(now, origin) {
  const image = (n) => `${origin}/images/${n}.png`;
  const saturday = daysToSaturday(now);
  // "Tonight" has to still be ahead of the run, whatever time CI starts it.
  const later = new Date(now.getTime() + 90 * 60_000);
  const sevenTonight = central(now, 0, 19);
  const tonight = sevenTonight > later ? sevenTonight : new Date(Math.ceil(later / 900_000) * 900_000);
  const created = iso(new Date(now - 20 * DAY));
  const updated = iso(new Date(now - 2 * DAY));

  const eventSeeds = [
    // title, category, start, venue, address, price, lat, lng, description, extra
    ['Riverbank Jazz Quartet with the Drake Student Horns', 'Music', tonight, 'The Lantern Room', '214 Court Ave', '$18', 41.5852, -93.6212,
      'Two sets of standards and originals in a 120-seat basement room. Doors open an hour before the first set and the kitchen stays open until the last one ends.', { is_featured: true }],
    ['Night Market on Court', 'Markets', new Date(tonight.getTime() + 30 * 60_000), 'Court Avenue Lot', '310 Court Ave', 'Free', 41.5847, -93.6235,
      'Forty local makers, four food trucks and a DJ under string lights. Leashed dogs are welcome.', {}],
    ['Improv Jam: Bring a Suggestion', 'Comedy', new Date(tonight.getTime() + 60 * 60_000), 'Second Story Comedy', '505 E Grand Ave', '$10 - $15', 41.5902, -93.6099,
      'The house team builds a full show out of whatever the first row shouts.', {}],
    ['Pottery Wheel for Beginners', 'Arts', central(now, 1, 18, 30), 'Kiln & Co. Studio', '1400 Walnut St', '$45', 41.5868, -93.6373,
      'Throw, trim and glaze a mug you pick up two weeks later. Clay, tools and an apron are included.', {}],
    ['Capital City Hoops vs. Quad Cities', 'Sports', central(now, 2, 19), 'Fieldhouse on Third', '730 3rd St', 'From $12', 41.5921, -93.6214,
      'A Friday-style rivalry game with a youth scrimmage at halftime.', {}],
    ['Saturday Farm Stand and Pancake Breakfast', 'Food', central(now, saturday || 7, 8), 'East Village Commons', '400 E Locust St', 'Free', 41.5913, -93.6078,
      'Eggs, squash, honey and bread from eleven growers inside forty miles.', { is_featured: true }],
    ['Family Fossil Dig', 'Family', central(now, saturday || 7, 10), 'Prairie Discovery Center', '3200 Grand Ave', '$8, under 3 free', 41.5841, -93.6622,
      'Kids brush out casts from a sand pit and take one home. Every child needs an adult.', {}],
    ['Late Show: The Paper Tigers', 'Music', central(now, saturday || 7, 21), 'The Lantern Room', '214 Court Ave', '$22', 41.5852, -93.6212,
      'Loud guitars, short songs, a new record.', {}],
    ['Winter Walk at Gray\'s Lake', 'Outdoor', central(now, (saturday || 7) + 1, 9), 'Gray\'s Lake Park', '2101 Fleur Dr', 'Free', 41.5677, -93.6397,
      'An easy two-mile loop with a naturalist. Dress for the wind off the water.', {}],
    ['Improvised Shakespeare, Two Acts and an Intermission You Will Not Forget', 'Entertainment', central(now, 8, 19, 30), 'Ingersoll Playhouse', '2814 Ingersoll Ave', '$28', 41.5858, -93.6532,
      'A brand new play in verse, made up from one title.', {}],
    ['Startup Coffee: Hiring Your First Five', 'Business', central(now, 9, 7, 30), 'Depot Coworking', '1100 Locust St', null, 41.5873, -93.6335,
      'Three founders on what they got wrong.', {}],
    ['Community Choir Open Rehearsal', 'Community', central(now, 11, 18), 'Beaverdale Hall', '2630 Beaver Ave', 'Free', 41.6153, -93.6722,
      'No audition. Sheet music is provided.', {}],
    ['Lakeside Polar Plunge and Chili Cook-off', 'Festival', central(now, 13, 11), 'Blue Heron Lake', '9001 E Army Post Rd', '$20', 41.5266, -93.7003,
      'Jump in, warm up, vote for a chili.', {}],
    ['Gallery Night: Prints of the Raccoon River', 'Arts', central(now, 15, 17), 'Valley Junction Print Shop', '128 5th St', 'Free', 41.5709, -93.7098,
      'Relief prints from nine Iowa artists, with the presses running.', {}],
  ];
  const events = full('events', eventSeeds.map(([title, category, start, venue, address, price, lat, lng, description, extra], i) => ({
    id: id('2', i + 1),
    title, category, venue, price, description,
    date: iso(start),
    event_start_utc: iso(start),
    event_start_local: iso(start),
    event_timezone: ZONE,
    location: `${venue}, ${address}, Des Moines, IA`,
    address,
    city: i === 13 ? 'West Des Moines' : 'Des Moines',
    state: 'IA',
    latitude: lat,
    longitude: lng,
    // One row without a photo: every card has a fallback and nobody looks at it.
    image_url: i === 3 ? null : image(i + 1),
    source_url: 'https://example.com/tickets',
    enhanced_description: description,
    geo_summary: description.split('. ')[0] + '.',
    geo_key_facts: i === 0 ? ['120 seats, first come', 'Street parking is free after 9 PM', 'All ages until 10 PM'] : [],
    geo_faq: i === 0 ? [{ question: 'Is there food?', answer: 'Yes, small plates until the last set ends.' }] : [],
    seo_keywords: [],
    previous_days: [],
    event_status: 'scheduled',
    is_enhanced: true,
    is_featured: false,
    is_recurring: false,
    is_hidden: false,
    is_merged: false,
    is_sponsored: false,
    time_tbd: false,
    trending_score: 90 - i * 4,
    popularity_score: 80 - i * 3,
    created_at: created,
    updated_at: updated,
    ...extra,
  })));

  const week = (open, close, closedDays = []) => ({
    version: 1,
    timeZone: ZONE,
    periods: [0, 1, 2, 3, 4, 5, 6].filter((d) => !closedDays.includes(d)).map((day) => ({
      open: { day, hour: open },
      close: { day: close >= 24 ? (day + 1) % 7 : day, hour: close % 24 },
    })),
  });
  const restaurantSeeds = [
    // name, slug, cuisine, price, rating, reviews, address, city, lat, lng, hours, description, extra
    ['Copper Kettle', 'copper-kettle', 'American', '$$', 4.7, 812, '418 E 6th St', 'Des Moines', 41.5907, -93.6094, week(0, 24),
      'Wood-fired chicken, corn from the farm down the road and a bar that takes its ice seriously.', { is_featured: true }],
    ['Trattoria Lucia', 'trattoria-lucia', 'Italian', '$$$', 4.6, 540, '2100 Ingersoll Ave', 'Des Moines', 41.5859, -93.6468, week(16, 22, [1]),
      'Hand-rolled pasta in a former hardware store. The pappardelle sells out by eight.', { is_featured: true, reservable: true }],
    ['Pho Riverside', 'pho-riverside', 'Vietnamese', '$', 4.8, 1290, '1211 6th Ave', 'Des Moines', 41.6011, -93.6248, week(10, 21),
      'Broth on since dawn, open until it runs out.', {}],
    ['The Corner Table at Sherman Hill Bakery and Provisions', 'corner-table-sherman-hill', 'Bakery', '$', 4.5, 233, '1501 Woodland Ave', 'Des Moines', 41.5889, -93.6391, week(7, 14, [1]),
      'Laminated pastry, a short sandwich list, twelve seats.', {}],
    ['Taqueria El Jacal', 'taqueria-el-jacal', 'Mexican', '$', 4.6, 967, '1900 SE 14th St', 'Des Moines', 41.5693, -93.5971, week(9, 26),
      'Al pastor off the spit and a salsa bar with a warning label.', {}],
    ['Northside Smokehouse', 'northside-smokehouse', 'BBQ', '$$', 4.4, 701, '805 N Ankeny Blvd', 'Ankeny', 41.7392, -93.6016, week(11, 21),
      'Burnt ends on weekends only.', {}],
    ['Sakura Counter', 'sakura-counter', 'Japanese', '$$$$', 4.9, 188, '222 5th St', 'West Des Moines', 41.5718, -93.7092, week(17, 23, [0, 1]),
      'Ten seats, one seating, whatever came in that morning.', { reservable: true }],
    ['Green Fork', 'green-fork', 'Vegetarian', '$$', 4.3, 356, '1024 Walnut St', 'Des Moines', 41.5866, -93.6324, week(11, 20),
      'Grain bowls that eat like dinner.', {}],
  ];
  const restaurants = full('restaurants', restaurantSeeds.map(([name, slug, cuisine, price, rating, reviews, address, city, lat, lng, hours, description, extra], i) => ({
    id: id('1', i + 1),
    name, slug, cuisine, description, city, rating,
    price_range: price,
    google_review_count: reviews,
    google_rating_checked_at: updated,
    address,
    location: `${address}, ${city}, IA`,
    state: 'IA',
    latitude: lat,
    longitude: lng,
    hours_json: hours,
    business_status: 'OPERATIONAL',
    status: 'open',
    phone: `515-555-01${10 + i}`,
    website: 'https://example.com/menu',
    menu_url: 'https://example.com/menu',
    image_url: i === 3 ? null : image(20 + i),
    geo_summary: description,
    geo_key_facts: ['Parking behind the building', 'Patio seats 24 in season'],
    description_source: 'editor',
    is_featured: false,
    is_merged: false,
    is_sponsored: false,
    enhanced: true,
    popularity_score: 95 - i * 5,
    data_quality_score: 90,
    created_at: created,
    updated_at: updated,
    ...extra,
  })));

  const attractionSeeds = [
    ['Prairie Discovery Center', 'Museum', '3200 Grand Ave', 41.5841, -93.6622, 4.6, true, true, false],
    ['Riverfront Sculpture Walk', 'Park', '1330 Grand Ave', 41.5862, -93.6362, 4.8, false, true, true],
    ['Glasshouse Gardens', 'Garden', '909 Robert D Ray Dr', 41.5979, -93.6131, 4.7, true, true, false],
    ['Old Mill Observatory', 'Landmark', '4000 Observatory Rd', 41.6005, -93.6821, 4.3, false, true, true],
  ];
  const attractions = full('attractions', attractionSeeds.map(([name, type, address, lat, lng, rating, indoor, kids, free], i) => ({
    id: id('3', i + 1),
    name, type, address, rating,
    slug: name.toLowerCase().replace(/ /g, '-'),
    location: `${address}, Des Moines, IA`,
    city: 'Des Moines',
    description: 'A morning well spent, close to downtown and easy with a stroller.',
    latitude: lat, longitude: lng,
    image_url: image(40 + i),
    is_active: true, is_featured: i < 2, is_sponsored: false,
    is_indoor: indoor, is_kid_friendly: kids, is_free: free,
    website: 'https://example.com',
    created_at: created, updated_at: updated,
  })));

  const daysAgo = (n) => centralDay(new Date(now - n * DAY));
  const ledger = [
    ['opened', 'Copper Kettle', 'American', 'Des Moines', 6, 'source', restaurants[0].id],
    ['opened', 'Sakura Counter', 'Japanese', 'West Des Moines', 17, 'google_open', restaurants[6].id],
    ['closed', 'Harbor Lights Seafood', 'Seafood', 'Des Moines', 24, 'google_closed', null],
    ['opened', 'Northside Smokehouse', 'BBQ', 'Ankeny', 48, 'source', restaurants[5].id],
    ['closed', 'Bluestem Diner', 'American', 'Urbandale', 71, 'source', null],
    ['announced', 'Marigold Dosa House', 'Indian', 'Waukee', null, 'source', null, 'this spring'],
    ['announced', 'Little Harbor Oyster Bar and Raw Counter', 'Seafood', 'Des Moines', -24, 'source', null],
  ].map(([kind, name, cuisine, city, ago, basis, restaurantId, timeframe = null], i) => ({
    entry_id: id('7', i + 1), kind, name, cuisine, city,
    restaurant_id: restaurantId,
    location: `${city}, IA`,
    latitude: 41.59, longitude: -93.62,
    event_date: ago === null ? null : daysAgo(ago),
    expected_timeframe: timeframe,
    date_basis: basis,
    source_url: 'https://news.example.com/restaurants',
  }));

  const tripStart = centralDay(central(now, saturday || 7, 12));
  const tripEnd = centralDay(central(now, (saturday || 7) + 1, 12));
  const trips = full('trip_plans', [
    ['A slow Saturday in the East Village', 'Breakfast, a museum and a late show, all inside a mile.', '$120 - $160'],
    ['Grandparents are visiting', 'Two easy days with short drives and early dinners.', '$210'],
  ].map(([title, description, cost], i) => ({
    id: id('4', i + 1), user_id: USER.id, title, description,
    start_date: tripStart, end_date: tripEnd, status: 'saved',
    is_public: false, ai_generated: true, total_estimated_cost: cost,
    created_at: updated, updated_at: updated,
  })));
  const stop = (n, day, type, title, from, to, location, cost, reason, details = null) => ({
    item_id: id('5', n), day_number: day, order_index: n, item_type: type, title,
    description: null, location, start_time: from, end_time: to, duration_minutes: 90,
    notes: null, estimated_cost: cost, booking_url: null, is_confirmed: false,
    ai_suggested: true, ai_reason: reason, content_details: details,
  });
  const itinerary = [
    stop(1, 1, 'event', events[5].title, '08:00:00', '09:30:00', 'East Village Commons', 'Free', 'It opens the day and the bread goes fast.'),
    stop(2, 1, 'attraction', attractions[0].name, '10:00:00', '12:00:00', '3200 Grand Ave', '$8', 'Indoors, in case the wind picks up.'),
    stop(3, 1, 'restaurant', restaurants[0].name, '12:30:00', '14:00:00', '418 E 6th St', '$40', 'A ten minute walk from the last stop.'),
    stop(4, 1, 'event', events[7].title, '21:00:00', '23:00:00', 'The Lantern Room', '$22', 'You picked live music.'),
    stop(5, 2, 'attraction', attractions[2].name, '10:00:00', '11:30:00', '909 Robert D Ray Dr', '$10', 'Warm and green in any month.'),
  ];

  const articles = full('articles', [
    ['Where to eat after a show downtown', 'where-to-eat-after-a-show', 'Food'],
    ['Eleven free things to do with kids this month', 'free-things-with-kids', 'Family'],
    ['A first-timer\'s guide to the East Village', 'first-timers-guide-east-village', 'Neighborhoods'],
  ].map(([title, slug, category], i) => ({
    id: id('6', i + 1), title, slug, category,
    content: '## Start here\n\nMost kitchens near Court Avenue close at ten. These do not.\n\n- **Copper Kettle**, open all night\n- **Taqueria El Jacal**, until two',
    excerpt: 'Most kitchens near Court Avenue close at ten. These do not.',
    featured_image_url: image(60 + i), status: 'published', tags: ['guide'],
    view_count: 420, published_at: updated, created_at: created, updated_at: updated,
  })));
  const hotels = full('hotels', [['Hotel Merriwether', 'Downtown', 4.5, 189], ['The Depot Inn', 'East Village', 4, 142]].map(([name, area, stars, rate], i) => ({
    id: id('8', i + 1), name, area, slug: name.toLowerCase().replace(/ /g, '-'),
    description: 'Sixty rooms over a coffee bar, two blocks from the river.',
    short_description: 'Sixty rooms over a coffee bar.', address: '700 Locust St', city: 'Des Moines', state: 'IA',
    image_url: image(70 + i), gallery_urls: [], amenities: ['Free parking', 'Gym', 'Pets allowed'],
    star_rating: stars, price_range: '$$', avg_nightly_rate: rate, hotel_type: 'Boutique',
    latitude: 41.5866, longitude: -93.6266, is_featured: i === 0, is_active: true, created_at: created, updated_at: updated,
  })));
  const deals = full('deals', [['Half-price flatbreads', 'Copper Kettle', 'percentage', '50%'], ['Free coffee with any pastry', 'The Corner Table', 'free_item', 'Free coffee']].map(([title, business, type, value], i) => ({
    id: id('9', i + 1), title, business_name: business, entity_type: 'restaurant', entity_id: restaurants[i ? 3 : 0].id,
    deal_type: type, discount_value: value, description: 'Dine-in only.', is_active: true, is_verified: true, is_featured: i === 0,
    redemption_count: 12, days_of_week: ['monday', 'tuesday'], start_time: '15:00:00', end_time: '18:00:00',
    image_url: image(80 + i), created_at: created, updated_at: updated,
  })));

  const favorites = (table, kind, picks) => full(table, picks.map((contentId, i) => ({
    id: id('b', i + (kind === 'restaurant' ? 20 : 1)), user_id: USER.id, content_type: kind, content_id: contentId,
    created_at: updated,
  })));

  return {
    tables: {
      events, restaurants, attractions, articles, hotels, deals, trip_plans: trips,
      profiles: full('profiles', [{
        id: id('c', 1), user_id: USER.id, first_name: 'Casey', last_name: 'Fixture', email: USER.email,
        location: 'Des Moines', interests: ['music', 'food', 'outdoors'], user_role: 'user',
        communication_preferences: { email_notifications: true, sms_notifications: false, event_recommendations: true },
        created_at: created, updated_at: updated,
      }]),
      user_roles: [{ id: id('c', 2), user_id: USER.id, role: 'user', created_at: created }],
      user_subscriptions: full('user_subscriptions', [{
        id: id('c', 3), user_id: USER.id, plan_id: id('c', 4), platform: 'web', status: 'active',
        current_period_start: created, current_period_end: iso(new Date(now.getTime() + 12 * DAY)),
        cancel_at_period_end: false, created_at: created, updated_at: updated,
        plan: { name: 'insider' }, subscription_plans: { name: 'insider' },
      }]),
      user_event_interactions: full('user_event_interactions', [0, 3, 5, 9].map((n, i) => ({
        id: id('b', 40 + i), user_id: USER.id, event_id: events[n].id, interaction_type: 'favorite', created_at: updated,
      }))),
      content_favorites: [
        ...favorites('content_favorites', 'restaurant', [restaurants[0].id, restaurants[2].id]),
        ...favorites('content_favorites', 'attraction', [attractions[2].id]),
      ],
      saved_searches: full('saved_searches', [{
        id: id('d', 1), user_id: USER.id, name: 'Free this weekend', search_type: 'event_list', alerts_enabled: true,
        filters: { q: '', price: 'free', preset: 'this-weekend' }, use_count: 3, last_used: updated,
        created_at: created, updated_at: updated,
      }]),
      content_rating_aggregates: full('content_rating_aggregates', [
        ...events.slice(0, 1).map((e) => ({ content_id: e.id, content_type: 'event' })),
        ...restaurants.map((r) => ({ content_id: r.id, content_type: 'restaurant' })),
      ].map((r) => ({ ...r, average_rating: 4.5, total_ratings: 2, rating_5_count: 1, rating_4_count: 1, updated_at: updated }))),
      user_ratings: full('user_ratings', [
        ...[events[0].id, restaurants[0].id].flatMap((contentId, i) => [
          ['5', 'Got there at six and still found a seat at the bar. Worth the drive.', 1],
          ['4', 'Loud, but that is the point.', 2],
        ].map(([rating, text, n]) => ({
          id: id('e', i * 10 + n), user_id: id('f', n), content_id: contentId, content_type: i ? 'restaurant' : 'event',
          rating, review_text: text, helpful_count: 3, moderation_status: 'approved', is_approved: true, is_verified: false,
          created_at: updated, updated_at: updated,
          profiles: { first_name: n === 1 ? 'Morgan' : 'Sam', last_name: 'T', user_role: 'user' },
        }))),
      ]),
      // Nothing swiped, visited or voted yet; named so the log stays quiet.
      swipe_interactions: [], swipe_sessions: [], user_restaurant_interactions: [], votes: [],
      user_email_preferences: [],
      voting_categories: full('voting_categories', [['Best Pizza', 'best-pizza', 'pizza'], ['Best Coffee', 'best-coffee', 'coffee']].map(([name, slug, icon], i) => ({
        id: id('d', 10 + i), name, slug, icon, description: 'One vote each, open to everyone.', is_active: true,
        voting_start: created, voting_end: iso(new Date(now.getTime() + 30 * DAY)), created_at: created,
      }))),
    },
    ledger,
    itinerary,
  };
}

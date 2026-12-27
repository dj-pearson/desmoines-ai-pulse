#!/usr/bin/env node
/**
 * A stand-in for Supabase that the iOS and Android screenshot runs talk to.
 *
 * WHY A SERVER AND NOT A STUB IN THE APPS. Both apps take their backend address
 * at build time, so the screens job builds them with this address and neither
 * app carries a line of fixture code. There is nothing to gate, and nothing a
 * Release build could reach. Both platforms also get the same rows.
 *
 * WHAT IT IS NOT. It answers the PostgREST filters the apps send well enough
 * for a screen to show the right kind of rows. It is not a check on those
 * filters: an operator it does not know matches everything.
 *
 *   node scripts/app-screens/fixture-server.mjs --port 8787 --origin http://10.0.2.2:8787 --out DIR
 *
 * --origin is how the device spells this server; image URLs are built from it.
 * --out receives what the Android test posts to /__screens/<file>, plus
 * requests.log, which names every request nothing here answers.
 */
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { photo } from './photo.mjs';
import { USER, buildRows } from './rows.mjs';

/** Splits on commas that are not inside parentheses or double quotes. */
function splitTop(text) {
  const parts = [];
  let depth = 0, quoted = false, part = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\\' && quoted) { part += c + (text[++i] ?? ''); continue; }
    if (c === '"') quoted = !quoted;
    else if (!quoted && c === '(') depth++;
    else if (!quoted && c === ')') depth--;
    if (c === ',' && depth === 0 && !quoted) { parts.push(part); part = ''; } else part += c;
  }
  if (part) parts.push(part);
  return parts;
}

const unquote = (s) => (/^".*"$/s.test(s) ? s.slice(1, -1).replace(/\\(.)/g, '$1') : s);

/** Numbers and dates compare by value; everything else as text. */
function order(cell, value) {
  if (typeof cell === 'number') return cell - Number(value);
  const a = Date.parse(cell), b = Date.parse(value);
  if (/^\d{4}-\d\d-\d\d/.test(String(cell)) && !Number.isNaN(a) && !Number.isNaN(b)) return a - b;
  return String(cell).localeCompare(value);
}

function regex(source, flags) {
  try {
    return new RegExp(source.replace(/\[\[:<:\]\]|\[\[:>:\]\]|\\[ym]/g, '\\b'), flags);
  } catch {
    return null;
  }
}

/** One `op.value` test against a row's cell. */
function matches(cell, test) {
  if (test.startsWith('not.')) return !matches(cell, test.slice(4));
  const dot = test.indexOf('.');
  const op = test.slice(0, dot).replace(/\(.*\)$/, '');
  const value = unquote(test.slice(dot + 1));
  // One SDK spells it is.null and the other is.NULL; PostgREST takes both.
  if (op === 'is') return value.toLowerCase() === 'null' ? cell == null : String(cell) === value.toLowerCase();
  if (cell == null) return false;
  switch (op) {
    case 'eq': return String(cell).toLowerCase() === value.toLowerCase() || order(cell, value) === 0;
    case 'neq': return String(cell) !== value;
    case 'gt': return order(cell, value) > 0;
    case 'gte': return order(cell, value) >= 0;
    case 'lt': return order(cell, value) < 0;
    case 'lte': return order(cell, value) <= 0;
    case 'in': return splitTop(value.replace(/^\(|\)$/g, '')).map(unquote).some((v) => v.toLowerCase() === String(cell).toLowerCase());
    case 'like':
    case 'ilike': {
      const source = value.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/[*%]/g, '.*');
      return new RegExp(`^${source}$`, 'is').test(String(cell));
    }
    case 'match': return regex(value, '')?.test(String(cell)) ?? true;
    case 'imatch': return regex(value, 'i')?.test(String(cell)) ?? true;
    default: return true;
  }
}

/** `a.eq.1,and(b.gte.2,c.is.null)` against a row, joined by `or` or `and`. */
function matchesTree(row, body, join) {
  const results = splitTop(body).map((term) => {
    const group = term.match(/^(not\.)?(and|or)\((.*)\)$/s);
    if (group) return matchesTree(row, group[3], group[2]) !== Boolean(group[1]);
    const dot = term.indexOf('.');
    const column = term.slice(0, dot);
    return !(column in row) || matches(row[column], term.slice(dot + 1));
  });
  return join === 'or' ? results.some(Boolean) : results.every(Boolean);
}

const RESERVED = new Set(['select', 'order', 'limit', 'offset', 'on_conflict', 'columns', 'apikey']);

export function query(rows, params) {
  let out = rows;
  for (const [key, value] of params) {
    if (key === 'or' || key === 'and') {
      out = out.filter((row) => matchesTree(row, value.replace(/^\(|\)$/g, ''), key));
    } else if (!RESERVED.has(key) && !key.includes('.')) {
      out = out.filter((row) => !(key in row) || matches(row[key], value));
    }
  }
  const sorts = (params.get('order') ?? '').split(',').filter(Boolean).map((s) => s.split('.'));
  if (sorts.length) {
    out = [...out].sort((a, b) => {
      for (const [column, ...how] of sorts) {
        const x = a[column], y = b[column];
        if (x === y) continue;
        if (x == null) return 1;
        if (y == null) return -1;
        const by = typeof x === 'number' ? x - y : String(x).localeCompare(String(y));
        if (by) return how.includes('desc') ? -by : by;
      }
      return 0;
    });
  }
  const from = Number(params.get('offset') ?? 0);
  const limit = Number(params.get('limit') ?? 1000);
  return { rows: out.slice(from, from + limit), total: out.length, from };
}

const base64url = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

function session(now) {
  const issued = Math.floor(now / 1000);
  const at = new Date(now - 30 * 86_400_000).toISOString();
  const user = {
    id: USER.id, aud: 'authenticated', role: 'authenticated', email: USER.email,
    email_confirmed_at: at, confirmed_at: at, last_sign_in_at: at, phone: '',
    app_metadata: { provider: 'email', providers: ['email'] },
    user_metadata: { first_name: 'Casey', last_name: 'Fixture', accepted_terms: true, terms_accepted: true },
    identities: [{
      identity_id: USER.id, id: USER.id, user_id: USER.id, provider: 'email', email: USER.email,
      identity_data: { email: USER.email, sub: USER.id }, last_sign_in_at: at, created_at: at, updated_at: at,
    }],
    factors: [], created_at: at, updated_at: at, is_anonymous: false,
  };
  const claims = {
    sub: USER.id, aud: 'authenticated', role: 'authenticated', email: USER.email, iss: 'fixture',
    iat: issued, exp: issued + 86_400, aal: 'aal1', amr: [{ method: 'password', timestamp: issued }],
    session_id: USER.id, app_metadata: user.app_metadata, user_metadata: user.user_metadata,
  };
  // Shaped like a JWT because both SDKs read the claims; the signature is a word.
  const token = `${base64url({ alg: 'HS256', typ: 'JWT' })}.${base64url(claims)}.fixture`;
  return {
    access_token: token, refresh_token: 'fixture-refresh', token_type: 'bearer',
    expires_in: 86_400, expires_at: issued + 86_400, user,
  };
}

const hasWords = (row, text) => {
  const all = JSON.stringify([row.title, row.name, row.category, row.cuisine, row.venue, row.description]).toLowerCase();
  return text.toLowerCase().split(/\s+/).some((word) => all.includes(word));
};

function recommendations(events) {
  return events.map((e, i) => ({
    ...e,
    recommendation_score: 0.95 - i * 0.05,
    recommendation_reason: ['Because you like live music', 'Near you', 'Popular this week'][i % 3],
  }));
}

/** RPC name to its answer. The return shape is part of each function's contract. */
export function rpcs({ tables, ledger, itinerary }, now) {
  const upcoming = tables.events.filter((e) => Date.parse(e.date) >= now);
  const words = (rows, b) => rows.filter((r) => !b.search_query || hasWords(r, b.search_query));
  const wrapped = (b) => {
    const rows = words(tables.restaurants, b)
      .filter((r) => !b.cuisine_filter?.length || b.cuisine_filter.includes(r.cuisine))
      .filter((r) => !b.price_filter?.length || b.price_filter.includes(r.price_range));
    const from = b.offset_count ?? 0;
    return rows.slice(from, from + (b.limit_count ?? 50)).map((r) => ({ restaurant_data: r, total_count: rows.length }));
  };
  const values = {
    restaurant_cuisine: tables.restaurants.map((r) => r.cuisine),
    restaurant_location: tables.restaurants.map((r) => r.location),
    article_category: tables.articles.map((a) => a.category),
    hotel_area: tables.hotels.map((h) => h.area),
  };
  return {
    get_rotated_restaurants: wrapped,
    search_restaurants_by_relevance: (b) => words(tables.restaurants, { search_query: b.search_query ?? b.p_query }),
    fuzzy_search_restaurants: (b) => words(tables.restaurants, b),
    restaurants_within_radius: () => tables.restaurants,
    restaurants_within_radius_v2: () => tables.restaurants,
    restaurant_ledger: () => ledger,
    search_dishes: () => [{
      restaurant_data: tables.restaurants[1], item_name: 'Pappardelle with short rib', section_name: 'Pasta',
      price: '$24', captured_at: new Date(now - 9 * 86_400_000).toISOString(), match_count: 2,
    }],
    fuzzy_search_events: (b) => words(upcoming, b),
    search_events_near_location: () => upcoming,
    get_trending_events: (b) => recommendations(upcoming).slice(0, b.p_limit ?? 10),
    get_personalized_recommendations: (b) => recommendations(upcoming).slice(0, b.p_limit ?? 10),
    get_personalized_recommendations_v2: (b) => recommendations(upcoming).slice(0, b.p_limit ?? 10),
    attractions_within_radius: () => tables.attractions,
    filter_values: (b) => [...new Set(values[b.p_source] ?? [])].sort().map((value) => ({ value })),
    get_trip_itinerary: () => itinerary,
    get_trip_planner_usage: () => 1,
    get_active_ads: () => [],
    get_my_taste_signals: () => [],
    voting_category_tallies: () => tables.voting_categories.map((c) => ({ category_id: c.id, vote_count: 64 })),
    voting_winners: () => [],
    voting_award_winners: () => [],
    review_author_names: (b) => (b.p_user_ids ?? []).map((user, i) => ({ user_id: user, display_name: ['Morgan T.', 'Sam R.'][i % 2] })),
    increment_event_view: () => null,
    get_surprise_pick: () => upcoming.slice(0, 1),
  };
}

/** Edge functions a launch or a main screen calls. */
const FUNCTIONS = {
  'version-check': (body) => ({
    platform: body.platform ?? 'ios', currentVersion: body.version ?? '1.0.0', minSupportedVersion: '1.0.0',
    latestVersion: '1.0.0', forceUpgrade: false, updateAvailable: false, storeUrl: null, message: null,
  }),
};

export function createFixtureServer({ origin, out, now = () => Date.now() }) {
  if (out) mkdirSync(out, { recursive: true });
  const log = (line) => { if (out) appendFileSync(join(out, 'requests.log'), line + '\n'); };

  return createServer((request, response) => {
    const chunks = [];
    request.on('data', (c) => chunks.push(c));
    request.on('end', () => {
      const raw = Buffer.concat(chunks);
      const url = new URL(request.url, origin);
      const send = (status, body, headers = {}) => {
        log(`${status} ${request.method} ${decodeURIComponent(request.url).slice(0, 400)}`);
        response.writeHead(status, { 'content-type': 'application/json', ...headers });
        // A count is asked for with HEAD, and a body on that answer breaks the client.
        response.end(request.method === 'HEAD' || body === undefined ? undefined : JSON.stringify(body));
      };
      try {
        route({ request, response, raw, url, send, out, origin, time: now() });
      } catch (error) {
        log(`500 ${request.method} ${request.url} ${error.stack}`);
        if (!response.headersSent) send(500, { message: String(error) });
      }
    });
  });
}

function route({ request, response, raw, url, send, out, origin, time }) {
  const [, first, ...rest] = url.pathname.split('/');

  if (first === 'images') {
    response.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'max-age=3600' });
    response.end(photo(Number.parseInt(rest[0], 10) || 0));
    return;
  }
  if (first === '__screens' && request.method === 'POST' && out) {
    // Only a plain file name: this writes to the runner's disk.
    if (!/^[\w-]+\.(jpg|txt)$/.test(rest[0] ?? '')) return send(400, { message: 'bad name' });
    (rest[0].endsWith('.txt') ? appendFileSync : writeFileSync)(join(out, rest[0]), raw);
    return send(200, {});
  }
  if (first === '__health') return send(200, { ok: true });

  let body = {};
  try { body = JSON.parse(raw.toString() || '{}'); } catch { /* not JSON */ }

  if (first === 'auth') {
    const what = rest[1];
    if (what === 'token') {
      const wrong = url.searchParams.get('grant_type') === 'password' && body.password !== USER.password;
      return wrong ? send(400, { code: 400, error_code: 'invalid_credentials', msg: 'Invalid login credentials' }) : send(200, session(time));
    }
    if (what === 'user') return send(200, session(time).user);
    if (what === 'logout') return send(204);
    return send(200, {});
  }
  if (first === 'functions') {
    const answer = FUNCTIONS[rest[1]];
    return answer ? send(200, answer(body)) : send(404, { message: `no fixture for function ${rest[1]}` });
  }
  if (first !== 'rest') return send(404, { message: 'no fixture' });

  const data = buildRows(new Date(time), origin);
  const one = (request.headers.accept ?? '').includes('vnd.pgrst.object');
  const list = ({ rows, total, from = 0 }) => {
    if (one) {
      return rows.length === 1
        ? send(200, rows[0])
        : send(406, { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned', details: `The result contains ${rows.length} rows` });
    }
    const range = rows.length ? `${from}-${from + rows.length - 1}` : '*';
    return send(200, rows, { 'content-range': `${range}/${total}` });
  };

  if (rest[1] === 'rpc') {
    const answer = rpcs(data, time)[rest[2]];
    if (!answer) return send(404, { code: 'PGRST202', message: `no fixture for function ${rest[2]}` });
    const result = answer(body);
    return Array.isArray(result) ? list(query(result, url.searchParams)) : send(200, result);
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    // Writes succeed and are forgotten, so every screenshot starts from the same rows.
    const wantsRow = (request.headers.prefer ?? '').includes('return=representation');
    return send(request.method === 'POST' ? 201 : 200, wantsRow ? [].concat(body) : undefined);
  }
  const rows = data.tables[rest[1]];
  if (!rows) {
    // An empty table, but named in the log: this is how a missing fixture shows up.
    console.log(`no fixture rows for ${rest[1]}`);
    return list({ rows: [], total: 0 });
  }
  return list(query(rows, url.searchParams));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const option = (name, fallback) => {
    const at = process.argv.indexOf(`--${name}`);
    return at < 0 ? fallback : process.argv[at + 1];
  };
  const port = Number(option('port', 8787));
  const origin = option('origin', `http://127.0.0.1:${port}`);
  createFixtureServer({ origin, out: option('out') }).listen(port, '127.0.0.1', () => {
    console.log(`fixture server on ${port}, spelled ${origin} by the device`);
  });
}

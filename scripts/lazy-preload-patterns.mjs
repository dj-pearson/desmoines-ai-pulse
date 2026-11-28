/**
 * Chunks that must NOT be preloaded in the shipped HTML.
 *
 * Single source of truth, imported by BOTH vite.config.ts (which strips them
 * from the built HTML) and scripts/prerender.mjs (which strips them again from
 * the serialized DOM). Both stages are required, and the second is the
 * non-obvious one:
 *
 *   1. Vite emits <link rel="modulepreload"> for the entry's import graph.
 *      The build plugin removes the heavy ones.
 *   2. The prerenderer then loads that page in Chromium. As lazy routes and
 *      components render, Vite's runtime __vitePreload helper INJECTS fresh
 *      modulepreload links into the live document head.
 *   3. page.content() serializes that DOM — links included — and for the '/'
 *      route writes it straight back over dist/index.html.
 *
 * So prerendering silently converts runtime-lazy chunks back into eager
 * preloads. Without step 2, a production homepage downloads the 3D engine, the
 * rich-text editor, Recharts and D3 before first paint (~440KB gzipped) even
 * though every one of them is behind a lazy boundary.
 *
 * Keeping the list here means adding a chunk fixes both stages at once.
 */
export const LAZY_PRELOAD_PATTERNS = [
  'vendor-maps',
  'vendor-three',
  'vendor-editor',
  'vendor-recharts',
  'vendor-d3',
  'HeroCityLite',
  'HeroCity',
];

/** Build the link-stripping regexes. Fresh objects each call — these are /g. */
export function lazyPreloadRegexes() {
  return LAZY_PRELOAD_PATTERNS.map(
    (name) => new RegExp(`<link rel="modulepreload"[^>]*${name}[^>]*>\\s*`, 'g'),
  );
}

/** Strip heavy modulepreload links from an HTML string. Returns [html, count]. */
export function stripLazyPreloads(html) {
  let count = 0;
  let out = html;
  for (const re of lazyPreloadRegexes()) {
    out = out.replace(re, () => {
      count++;
      return '';
    });
  }
  return [out, count];
}

/**
 * Strip EVERY modulepreload the prerenderer added that Vite did not emit.
 *
 * This supersedes the named-chunk allowlist above for the general case. That
 * list was written for the handful of heavy vendor chunks somebody noticed;
 * diffing the Vite-built HTML against the prerendered HTML showed ~30 MORE
 * runtime-injected preloads (route chunks, admin dashboards, search, calendar)
 * that the allowlist never covered. Maintaining a name list means re-finding
 * this bug every time a chunk is added.
 *
 * The invariant is simple and does not need maintenance: Vite emits preloads
 * for the entry's static import graph at build time. Anything appearing ONLY
 * after Chromium ran the page was injected by the __vitePreload runtime helper
 * for a chunk that is, by definition, lazily loaded. Preloading it in the
 * initial HTML is exactly backwards.
 *
 * @param html      serialized DOM from the prerenderer
 * @param buildHtml the Vite-built index.html, before prerendering
 */
export function stripInjectedPreloads(html, buildHtml) {
  const hrefsIn = (src) =>
    new Set(
      [...src.matchAll(/<link[^>]*rel="modulepreload"[^>]*href="([^"]+)"[^>]*>/g)].map((m) => m[1]),
    );

  const emitted = hrefsIn(buildHtml);
  let count = 0;

  const out = html.replace(/<link[^>]*rel="modulepreload"[^>]*>\s*/g, (tag) => {
    const href = tag.match(/href="([^"]+)"/)?.[1];
    if (href && emitted.has(href)) return tag; // Vite put it there; keep it.
    count++;
    return '';
  });

  return [out, count];
}

/**
 * Undo the font stylesheet's own onload mutation.
 *
 * index.html ships the correct async-CSS pattern:
 *
 *   <link rel="preload" as="style" href="…fonts.googleapis…"
 *         onload="this.onload=null;this.rel='stylesheet'">
 *
 * That handler is the whole point — it flips the link to a stylesheet only
 * AFTER it has downloaded, so the font CSS never blocks first paint. But the
 * prerenderer runs the page in Chromium, the handler fires, and page.content()
 * serializes the MUTATED link with rel="stylesheet" already applied. The
 * shipped HTML therefore render-blocks on a third-party origin from the very
 * first byte, which is exactly what the pattern existed to prevent.
 *
 * Measured on a production build before this fix: the local CSS resolved in
 * 10-17ms, the fonts.googleapis.com request took 3035ms, and FCP landed at
 * 3204ms — immediately after it. Every route's first paint was gated on a
 * third-party request, and on a network where fonts.googleapis.com is slow or
 * blocked the page shows nothing at all.
 *
 * Same class of bug as the modulepreload stripping above: prerendering bakes
 * runtime DOM mutations into the initial HTML and silently defeats any
 * optimisation that depends on progressive behaviour.
 */
export function restoreAsyncFontLinks(html) {
  let count = 0;
  const out = html.replace(
    /<link([^>]*?)rel="stylesheet"([^>]*?onload="this\.onload=null;this\.rel='stylesheet'"[^>]*?)>/g,
    (_m, before, after) => {
      count++;
      return `<link${before}rel="preload"${after}>`;
    },
  );
  return [out, count];
}

/**
 * Drop superseded Helmet JSON-LD blocks (WEB-SEO-013).
 *
 * MEASURED, not guessed. Five prerendered routes emitted the same schema @type
 * twice from Helmet-managed script tags: FAQPage on /events/today,
 * /events/ankeny, /events/johnston and /events/urbandale, and LocalBusiness on
 * the homepage. Google treats a duplicated entity type on one page as ambiguous
 * and may use neither copy.
 *
 * WEB-SEO-013's note attributed this to a route collision - "the React route
 * and the published pSEO page for the same slug each emit one". The bytes say
 * otherwise. On /events/ankeny the two blocks are both 733 bytes and differ at
 * exactly one character:
 *     "We currently have 0 upcoming events in Ankeny..."
 *     "We currently have 1 upcoming events in Ankeny..."
 * That is ONE component captured at two data states. Helmet updates the head by
 * removing its previous tags and inserting new ones, so a DOM snapshot taken
 * between those steps keeps both. The giveaway is that the affected set MOVES
 * between runs: production had /events/altoona duplicated and /events/ankeny
 * clean, while a local prerender of the same commit produced the opposite. No
 * wait fixes that - there is no observable "Helmet has settled" state, only a
 * longer gamble.
 *
 * FIXED AT SOURCE 2026-08-23 (WEB-SEO-008), and this is now a backstop rather
 * than the fix. Eight pages passed `faqData` whose every answer interpolates a
 * live count, so the loading render and the loaded render genuinely differed
 * and both got captured. They now pass `undefined` while loading, so the
 * loading render emits no FAQPage at all and there is only ever one block to
 * snapshot. The prerender summary went from "dropped 1" to "dropped 0" and
 * every hub route emits exactly one FAQPage. Keep this function: it still
 * catches the next component that does the same thing, and it counts what it
 * drops so the next one is visible rather than silently corrected.
 *
 * So the LAST block of each @type wins, which is the settled render, since
 * Helmet appends the newest. Only `data-rh` tags are considered: that attribute
 * is what marks a tag as Helmet-managed and therefore replaceable. A JSON-LD
 * block written directly into index.html is never touched.
 *
 * NOT a general "one @type per page" rule, and the difference matters. The
 * homepage's two LocalBusiness blocks were genuinely different objects, 1437
 * and 799 bytes, from two components that each emitted one - a source defect,
 * fixed in Index.tsx by giving SEOStructure the block the page already builds.
 * This function would have masked that by silently dropping the richer copy,
 * which is why every drop is counted and reported in the prerender summary
 * instead of being done quietly.
 */
export function dedupeJsonLd(html) {
  const blocks = [];
  const re = /<script([^>]*type="application\/ld\+json"[^>]*)>([\s\S]*?)<\/script>/g;

  for (let m = re.exec(html); m; m = re.exec(html)) {
    const [full, attrs, body] = m;
    const type = /"@type"\s*:\s*"([^"]+)"/.exec(body);
    blocks.push({
      full,
      index: m.index,
      helmet: /\bdata-rh\b/.test(attrs),
      type: type ? type[1] : null,
    });
  }

  // Last occurrence of each @type wins, among Helmet-managed blocks only.
  const lastOfType = new Map();
  for (const b of blocks) {
    if (b.helmet && b.type) lastOfType.set(b.type, b.index);
  }

  const doomed = blocks.filter((b) => b.helmet && b.type && lastOfType.get(b.type) !== b.index);
  if (doomed.length === 0) return [html, 0, []];

  // Splice from the end so earlier offsets stay valid.
  let out = html;
  for (const b of [...doomed].sort((a, c) => c.index - a.index)) {
    out = out.slice(0, b.index) + out.slice(b.index + b.full.length);
  }
  // THE @TYPES COME BACK WITH THE COUNT. A bare total says a duplicate happened
  // somewhere across 35 routes, which is not enough to act on - and the header
  // above is explicit that this function can mask a source defect, so the report
  // has to be specific enough to tell "Helmet caught mid-update" from "two
  // components each emit one". Third element, so existing two-element
  // destructures keep working.
  return [out, doomed.length, doomed.map((b) => b.type)];
}

/**
 * Drops the shell's default share tags where the page supplied its own
 * (WEB-SEO-074).
 *
 * index.html carries og:image, og:type and twitter:image WITHOUT data-rh, so
 * they survive as fallbacks for routes that render no share tags, and for
 * pages using ShareMeta, which emits only title, description and og:url and
 * relies on the shell's image. Helmet appends rather than replaces a tag it
 * does not own, so a restaurant page captured two og:image tags: the shell's
 * og-default.png first, then its own og-image card. Facebook, LinkedIn and
 * iMessage take the first, so every prerendered entity shared the generic card.
 *
 * Tagging the shell copies data-rh would not fix it: Helmet removes every
 * data-rh meta it did not render, which strips the image from ShareMeta pages.
 * So the shell copy is removed here, and only when a data-rh copy of the same
 * key exists. A page that set nothing keeps the fallback.
 *
 * Returns [html, dropped].
 */
export const SHARE_TAG_KEYS = [
  'property:og:type',
  'property:og:image',
  'property:og:image:width',
  'property:og:image:height',
  'property:og:image:alt',
  'name:twitter:image',
  'name:twitter:image:alt',
];

function shareTagKey(tag) {
  const m = /\b(property|name)=(["'])([^"']+)\2/i.exec(tag);
  if (!m) return null;
  const key = `${m[1].toLowerCase()}:${m[3].toLowerCase()}`;
  return SHARE_TAG_KEYS.includes(key) ? key : null;
}

export function dedupeShareTags(html) {
  const end = html.indexOf('</head>');
  if (end === -1) return [html, 0];
  const head = html.slice(0, end);
  const tags = [];
  const re = /<meta\b[^>]*>/gi;
  for (let m = re.exec(head); m; m = re.exec(head)) {
    const key = shareTagKey(m[0]);
    if (key) tags.push({ index: m.index, full: m[0], key, helmet: /\bdata-rh\b/i.test(m[0]) });
  }
  const owned = new Set(tags.filter((t) => t.helmet).map((t) => t.key));
  const doomed = tags.filter((t) => !t.helmet && owned.has(t.key));
  if (doomed.length === 0) return [html, 0];
  let out = head;
  for (const t of [...doomed].sort((a, b) => b.index - a.index)) {
    out = out.slice(0, t.index) + out.slice(t.index + t.full.length);
  }
  return [out + html.slice(end), doomed.length];
}

/**
 * Removes Leaflet's runtime image layers from a captured page.
 *
 * Chromium runs the app, so by capture time Leaflet has built a complete map:
 * one <img> per marker, one more per marker SHADOW, and one per visible tile.
 * Measured on the live prerendered /map, 2026-08-28:
 *
 *     1,958 elements in #root, of which 1,124 are <img>
 *       517  img.leaflet-marker-icon
 *       517  img.leaflet-marker-shadow
 *        87  img.leaflet-tile
 *     -----
 *     1,121 of them Leaflet's, against 550 words of actual page text
 *
 * NONE OF IT SURVIVES HYDRATION. react-leaflet initialises a fresh map and
 * rebuilds every pane, so these nodes are parsed, laid out, and thrown away.
 * What they cost in the meantime is real: 87 OpenStreetMap tile requests for a
 * viewport the visitor may never look at, 1,034 nodes React must walk past on
 * boot (WEB-PERF-023 AC3 is exactly this), and 517 elements carrying
 * role="button" tabindex="0" that are in the tab order and do nothing.
 *
 * NOTHING IS LOST TO A CRAWLER. marker-icon.png has alt="Marker", the shadows
 * and tiles have alt="", and the page's 550 words are untouched. This is the
 * opposite trade-off from WEB-SEO-006, which fought to get CONTENT into the
 * prerendered HTML - these are not content.
 *
 * THE ONE REAL COST, stated rather than buried: a visitor with JavaScript
 * disabled or still loading now sees an empty map frame instead of a static
 * snapshot. That snapshot was of a fixed viewport chosen at build time, so it
 * was already showing the wrong place to most people, and it could not be
 * panned, zoomed or clicked.
 *
 * Images only. The pane <div>s stay, because Leaflet expects its container
 * structure to be present and the divs are a few dozen nodes against a
 * thousand.
 */
export function stripLeafletRuntime(html) {
  // Self-closing <img> tags with a leaflet-* class. Matched on the class
  // attribute rather than on src: the marker src is the relative
  // "marker-icon.png", which is not distinctive, while the classes are.
  const re = /<img\b[^>]*\bclass="[^"]*\bleaflet-(?:marker-icon|marker-shadow|tile)\b[^"]*"[^>]*>/g;
  let removed = 0;
  const out = html.replace(re, () => {
    removed++;
    return '';
  });
  return removed === 0 ? [html, 0] : [out, removed];
}

/**
 * Removes the prerenderer's own handshake attribute from the shipped HTML.
 *
 * src/components/PrerenderSignal.tsx publishes data-queries-settled on <html>
 * so scripts/prerender.mjs knows when TanStack Query has finished. That is
 * build-time metadata: by the time the file is written it has served its whole
 * purpose, and leaving it in bakes `data-queries-settled="true"` into all 35
 * pages.
 *
 * NOTHING READS IT, so this is not a bug fix - it is the same hygiene applied
 * to the injected modulepreloads and the Leaflet panes. The reason to bother is
 * that a stale "true" in production HTML is actively misleading: it says the
 * queries have settled for a visitor whose queries have not started, and the
 * next person to grep production for a load signal would believe it.
 *
 * Attribute only. The <html> tag keeps its lang, class and style.
 */
export function stripPrerenderSignal(html) {
  const re = /\s*data-queries-settled="[^"]*"/g;
  let removed = 0;
  const out = html.replace(re, () => {
    removed++;
    return '';
  });
  return removed === 0 ? [html, 0] : [out, removed];
}

/**
 * SEO-001: positive proof a captured page rendered as ITSELF, not as the SPA
 * shell. Returns an array of human-readable failure reasons; empty means pass.
 *
 * WHY THIS EXISTS. prerender.mjs's header has always described "a strict check
 * that the page rendered as ITSELF before it is written", and threaded a
 * `strict` flag from renderPool() into renderRoute() to carry it. The check was
 * never implemented: `strict` was never read and `shellTitle` was computed and
 * never read. That is not an ordinary dead parameter — it is the mitigation the
 * whole PRERENDER_ENTITIES=false decision rested on, so the entity pass stayed
 * off to avoid a risk whose guard was a comment.
 *
 * THE FAILURE IT GUARDS AGAINST, measured. On a build with an unreachable
 * database all 877 entity URLs produced the same ~1,370 characters of promo
 * boilerplate with no title and no canonical of their own. In production with
 * the pass off, every entity page served the homepage title and H1 with zero
 * JSON-LD to any crawler that does not run JavaScript.
 *
 * WHAT IS DELIBERATELY NOT CHECKED: body length. Legitimate entity pages vary
 * enormously — a playground has far less to say than a restaurant — so any
 * threshold either rejects real pages or waves boilerplate through. The head is
 * where the discriminator actually lives, and all three checks below are head
 * checks for that reason.
 *
 * Live in this module rather than inline in prerender.mjs so it can be tested
 * offline against captured HTML, which is how the two regressions in
 * dedupeJsonLd were found.
 *
 * SEO-029: `shellTitle` may also be a list. The vite shell's title is not the
 * title production serves at an unrendered URL: Cloudflare's SPA fallback is
 * dist/index.html, which the hub pass has overwritten with the PRERENDERED
 * homepage ("Des Moines Insider | Events, Restaurants & Things to Do"). A gate
 * that only knew the vite title could not see the symptom it exists to stop,
 * so prerender.mjs passes both.
 *
 * @param {string} html      the captured document
 * @param {string} route     the pathname it was captured for
 * @param {string|null|Array<string|null>} shellTitle  title(s) that mean the
 *   page never rendered as itself: the vite shell's, and the homepage's
 * @param {string} [expectedCanonical] the path the canonical must name; the
 *   route itself unless it is declared in CANONICAL_ELSEWHERE
 *   (scripts/prerender-routes.mjs, SEO-036)
 * @returns {string[]} failure reasons, empty if the page is publishable
 */
export function strictGateFailures(html, route, shellTitle, expectedCanonical = route) {
  const failures = [];

  // Compare decoded text, so "&amp;" in one capture and "&" in another (Helmet
  // and vite do not escape identically) cannot hide a match.
  const decode = (t) =>
    t
      .replace(/&#x27;|&#39;|&apos;/g, "'")
      .replace(/&quot;/g, '"')
      // &amp; last, so "&amp;quot;" decodes to "&quot;" and not to '"'.
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' ')
      .trim();
  const forbidden = (Array.isArray(shellTitle) ? shellTitle : [shellTitle])
    .filter((t) => typeof t === 'string' && t.trim() !== '')
    .map(decode);

  const renderedTitle = /<title[^>]*>(.*?)<\/title>/is.exec(html)?.[1]?.trim() ?? null;
  if (!renderedTitle) {
    failures.push('no <title> at all');
  } else if (forbidden.includes(decode(renderedTitle))) {
    // The exact production symptom: ~1,070 entity URLs serving the homepage
    // title. A page still carrying the build shell's title never rendered
    // itself, whatever else is on it.
    failures.push(`still carrying the shell title (${JSON.stringify(renderedTitle)})`);
  }

  // A canonical that is not this route means Helmet either never committed or
  // committed another page's value. Compare path-only: the build host and the
  // production origin are not the same host, and a trailing slash is not a
  // difference worth failing a build over.
  const canonicalHref = /<link[^>]+rel=["']canonical["'][^>]*>/i
    .exec(html)?.[0]
    ?.match(/href=["']([^"']+)["']/i)?.[1];
  if (!canonicalHref) {
    failures.push('no canonical');
  } else {
    let canonicalPath = canonicalHref;
    try {
      canonicalPath = new URL(canonicalHref, 'https://desmoinesinsider.com').pathname;
    } catch {
      /* keep the raw value; the comparison below reports it as-is */
    }
    const norm = (p) => (p.length > 1 ? p.replace(/\/+$/, '') : p);
    if (norm(canonicalPath) !== norm(expectedCanonical)) {
      failures.push(`canonical points at ${canonicalPath}, not ${expectedCanonical}`);
    }
  }

  // Entity pages are exactly what AI assistants cite by name, and JSON-LD is how
  // they know what the page is about. An entity page with none is the shell with
  // a title on it.
  if ((html.match(/application\/ld\+json/g) || []).length === 0) {
    failures.push('no JSON-LD');
  }

  return failures;
}

/**
 * Which outbound link on a Catch Des Moines detail page is the event's own
 * site (WEB-BE-081). Pure and offline. The deny list lives in
 * sourceLinkDenyList.json, which crawlers/event_detail.py reads too.
 */
import denyList from "./sourceLinkDenyList.json" with { type: "json" };

const DENIED_DOMAINS: string[] = Object.values(denyList.domains).flat();

/** True for a host that is never an event's website, and for an unparseable URL. */
export function isDeniedSourceUrl(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return true;
  }
  return denyList.hostSubstrings.some((s) => host.includes(s)) ||
    DENIED_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));
}

/**
 * The hrefs of the anchors whose own text is "Visit Website".
 *
 * Each anchor is read up to its own closing tag. extract-catchdesmoines-urls
 * used a pattern that ran on past `</a>` to the next "Visit Website" anywhere
 * in the document, including the site's own label JSON, so on a page with no
 * such button it returned the first external link: the cookie banner's.
 */
export function visitWebsiteHrefs(html: string): string[] {
  const markup = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "");
  return [...markup.matchAll(/<a\b[^>]*\bhref=(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a>/gi)]
    .filter((m) => {
      const text = m[3].replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
      return /^visit website(\s*\([^)]*\))?$/i.test(text);
    })
    .map((m) => m[2]);
}

/** The URL when it is on catchdesmoines.com itself (not an archived copy). */
function catchUrl(url: string | null | undefined): URL | null {
  try {
    const u = new URL(url ?? "");
    return /(^|\.)catchdesmoines\.com$/i.test(u.hostname) ? u : null;
  } catch {
    return null;
  }
}

/**
 * `/event/<slug>/<id>`: the one rule for a Catch Des Moines event path. Group 1
 * is the slug, group 2 the listing id.
 *
 * The slug is anything up to the next slash. Simpleview keeps the title's
 * punctuation ("trivia-night-%40-the-merc", "live!", "(ages-2-5)"), and on
 * 2026-12-22 160 of the 540 event URLs in the site's sitemap had some. The list
 * walk accepted letters, digits and hyphens only and never fetched them
 * (WEB-BE-106). Build on this rather than writing another slug pattern;
 * crawlers/event_detail.py holds the Python copy, and both are tested against
 * _tests/fixtures/catchdesmoines-event-paths.json.
 */
export const CATCH_EVENT_PATH = "\\/event\\/([^/?#\"<>\\s]+)\\/(\\d+)";
/** A pathname that is exactly one event's page. */
export const CATCH_EVENT_PATHNAME = new RegExp(`^${CATCH_EVENT_PATH}\\/?$`, "i");

/** A catchdesmoines.com page that is not one event's page: /events/ with any
 *  filter, or the home page. It says nothing about which event a row is. */
export function isCatchListingUrl(url: string | null | undefined): boolean {
  const u = catchUrl(url);
  return u !== null && !CATCH_EVENT_PATHNAME.test(u.pathname);
}

/** `/event/<slug>/<id>/`, absolute and without its query, or null. */
export function catchDetailUrl(href: unknown): string | null {
  if (typeof href !== "string" || !href.trim()) return null;
  try {
    const u = catchUrl(new URL(href.trim(), "https://www.catchdesmoines.com/").toString());
    return u && CATCH_EVENT_PATHNAME.test(u.pathname)
      ? `https://www.catchdesmoines.com${u.pathname.replace(/\/?$/, "/")}`
      : null;
  } catch {
    return null;
  }
}

/** Letters and digits of a title or slug, with "&" and "and" read as nothing:
 *  a slug spells "&" either way. */
function titleKey(text: string): string {
  let t = text;
  try {
    t = decodeURIComponent(text);
  } catch { /* a title with a bare percent sign */ }
  return t.toLowerCase()
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/g, " ")
    .replace(/[-_]/g, " ")
    .replace(/\band\b/g, " ")
    .replace(/[^a-z0-9]/g, "");
}

/**
 * The event page of each item read off a Catch Des Moines listing.
 *
 * The listing itself was stored as the source link of every such event (328
 * rows on 2026-12-21): the prompt asks the model for detail_url, the scraper
 * hands it page text with the links already stripped, and firecrawl-scraper
 * never read the field. So the page's own links are the authority. The model's
 * detail_url counts only if the page has that link, and otherwise the title
 * has to match exactly one of them. No match gives "", which the site and both
 * apps show as no link.
 *
 * Items from any other page come back untouched.
 */
export function linkCatchItems<T extends object>(items: T[], html: string, pageUrl: string): T[] {
  if (!isCatchListingUrl(pageUrl)) return items;
  const byTitle = new Map<string, Set<string>>();
  const onPage = new Set<string>();
  for (const [, , href] of html.matchAll(/\bhref=(["'])(.*?)\1/gi)) {
    const url = catchDetailUrl(href);
    if (!url) continue;
    onPage.add(url);
    const key = titleKey(CATCH_EVENT_PATHNAME.exec(new URL(url).pathname)![1]);
    byTitle.set(key, (byTitle.get(key) ?? new Set()).add(url));
  }
  return items.map((item) => {
    const { title, detail_url, source_url } = item as Record<string, unknown>;
    if (typeof source_url === "string" && /^https?:/i.test(source_url) && !isCatchListingUrl(source_url)) return item;
    const claimed = catchDetailUrl(detail_url);
    const matches = typeof title === "string" ? byTitle.get(titleKey(title)) : undefined;
    const url = claimed && onPage.has(claimed) ? claimed : matches?.size === 1 ? [...matches][0] : "";
    return { ...item, source_url: url };
  });
}

/** Whether a re-scrape's link should replace the stored one. */
export function isBetterSourceUrl(stored: string, scraped: string): boolean {
  if (!scraped || scraped === stored || isCatchListingUrl(scraped)) return false;
  if (!stored || isCatchListingUrl(stored)) return true;
  // The venue's own page beats a Catch Des Moines page, never the reverse.
  return catchUrl(stored) !== null && catchUrl(scraped) === null;
}

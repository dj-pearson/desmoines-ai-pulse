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

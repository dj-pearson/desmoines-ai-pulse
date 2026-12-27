/**
 * The two text rules every RSS document needs. No imports: /rss.xml is built by
 * a script (scripts/lib/rssFeed.ts) and /feeds/* by a Pages Function.
 */
export function xmlEscape(s: string): string {
  return (
    s
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;")
      // Characters XML 1.0 forbids outright; a feed reader rejects the whole
      // document over one of them.
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
  );
}

/** RFC 822 as RSS 2.0 requires it: "Wed, 01 Oct 2026 04:04:24 GMT". */
export function rfc822(d: Date): string {
  return d.toUTCString();
}

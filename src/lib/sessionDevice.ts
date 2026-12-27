import { formatInCentralTime } from "@/lib/timezone";

/**
 * A signed-in session in words, from its user agent.
 *
 * Only what the string says: a browser it doesn't recognise is "A browser",
 * and one that isn't a browser or either app is "Unknown device", which is
 * what someone looking for a stranger should see. The apps send no name of
 * their own: iOS sends CFNetwork's default and Android its HTTP library's.
 */
export function describeSessionDevice(userAgent: string | null | undefined): string {
  const ua = userAgent ?? "";
  if (/CFNetwork|DesMoinesInsider/i.test(ua)) return "iPhone or iPad app";
  if (/^(okhttp|ktor)/i.test(ua)) return "Android app";
  if (!/^Mozilla\//.test(ua)) return "Unknown device";

  // Order matters: Edge, Opera and Samsung also say Chrome, and Chrome says Safari.
  const browser =
    /Edg(A|iOS)?\//.test(ua) ? "Edge"
    : /OPR\/|Opera/.test(ua) ? "Opera"
    : /SamsungBrowser\//.test(ua) ? "Samsung Internet"
    : /Firefox\/|FxiOS\//.test(ua) ? "Firefox"
    : /Chrome\/|CriOS\//.test(ua) ? "Chrome"
    : /Safari\//.test(ua) ? "Safari"
    : "A browser";
  // iPhone before Mac: an iPhone's string says "like Mac OS X".
  const system =
    /iPhone/.test(ua) ? "iPhone"
    : /iPad/.test(ua) ? "iPad"
    : /Android/.test(ua) ? "Android"
    : /Windows/.test(ua) ? "Windows"
    : /CrOS/.test(ua) ? "Chromebook"
    : /Macintosh|Mac OS X/.test(ua) ? "Mac"
    : /Linux/.test(ua) ? "Linux"
    : null;
  return system ? `${browser} on ${system}` : browser;
}

/** "today", "yesterday" or "on Mon, Jan 5", in Central time. */
export function sessionDay(instant: string, now: Date = new Date()): string {
  const day = (at: Date | string) => formatInCentralTime(at, "yyyy-MM-dd");
  const on = day(instant);
  if (on === day(now)) return "today";
  if (on === day(new Date(now.getTime() - 24 * 60 * 60 * 1000))) return "yesterday";
  const sameYear = on.slice(0, 4) === day(now).slice(0, 4);
  return `on ${formatInCentralTime(instant, sameYear ? "EEE, MMM d" : "MMM d, yyyy")}`;
}

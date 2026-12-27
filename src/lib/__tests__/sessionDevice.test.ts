import { describe, expect, it } from "vitest";
import { describeSessionDevice, sessionDay } from "@/lib/sessionDevice";

const WIN = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko)";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)";

describe("describeSessionDevice", () => {
  it.each([
    [`${WIN} Chrome/131.0.0.0 Safari/537.36`, "Chrome on Windows"],
    [`${WIN} Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0`, "Edge on Windows"],
    [`${MAC} Version/18.1 Safari/605.1.15`, "Safari on Mac"],
    [`${IPHONE} Version/18.1 Mobile/15E148 Safari/604.1`, "Safari on iPhone"],
    [`${IPHONE} CriOS/131.0.0.0 Mobile/15E148 Safari/604.1`, "Chrome on iPhone"],
    ["Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0", "Firefox on Linux"],
    ["Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/27.0 Chrome/125.0.0.0 Mobile Safari/537.36", "Samsung Internet on Android"],
    ["DesMoinesInsider/42 CFNetwork/1568.200.51 Darwin/24.1.0", "iPhone or iPad app"],
    ["okhttp/4.12.0", "Android app"],
    ["ktor-client", "Android app"],
    ["Mozilla/5.0 (SomethingNew)", "A browser"],
    ["curl/8.5.0", "Unknown device"],
    ["", "Unknown device"],
    [null, "Unknown device"],
  ])("%s", (ua, expected) => {
    expect(describeSessionDevice(ua)).toBe(expected);
  });
});

describe("sessionDay", () => {
  // 11:30pm on Jan 5 in Des Moines, already Jan 6 in UTC.
  const now = new Date("2026-01-06T05:30:00Z");
  it.each([
    ["2026-01-05T06:30:00Z", "today"],
    ["2026-01-05T05:30:00Z", "yesterday"],
    ["2026-01-02T18:00:00Z", "on Fri, Jan 2"],
    ["2025-12-30T18:00:00Z", "on Dec 30, 2025"],
  ])("%s is %s", (instant, expected) => {
    expect(sessionDay(instant, now)).toBe(expected);
  });
});

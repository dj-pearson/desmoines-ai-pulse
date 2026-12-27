/**
 * One position from the browser, for "nearest first" on the restaurant pages.
 * Called only from a click: asking on load is a permission prompt nobody
 * expected. The position is never stored or put in the URL.
 */
export interface BrowserPosition {
  latitude: number;
  longitude: number;
}

export const LOCATION_FAILED_MESSAGE = "We couldn't get your location, so the list keeps its usual order.";
export const LOCATION_UNSUPPORTED_MESSAGE = "This browser can't share a location.";

/** Resolves with the position, or rejects with an Error whose message can be shown. */
export function requestBrowserLocation(): Promise<BrowserPosition> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      reject(new Error(LOCATION_UNSUPPORTED_MESSAGE));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({ latitude: coords.latitude, longitude: coords.longitude }),
      () => reject(new Error(LOCATION_FAILED_MESSAGE)),
      { enableHighAccuracy: false, timeout: 10_000, maximumAge: 5 * 60_000 },
    );
  });
}

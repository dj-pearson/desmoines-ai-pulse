import Foundation
import CoreLocation

/// A restaurant near the venue that is open when dinner would start.
struct DinnerPick: Identifiable {
    let restaurant: Restaurant
    let distanceMiles: Double

    var id: String { restaurant.id }
}

/// "Dinner before the show" on event detail. A port of pickDinnerBeforeShow
/// (src/lib/tonightPairings.ts) and the page's evening rule
/// (src/pages/EventDetails.tsx); DinnerBeforeShowTests carries the web's
/// fixtures and src/lib/__tests__/iosDinnerParity.test.ts compares the numbers.
///
/// Hours come from hours_json only. The web also reads hours typed as text,
/// which RestaurantHours does not parse, so such a place is left out here
/// rather than called open.
enum DinnerBeforeShow {
    /// Further than this from the venue is not nearby.
    static let maxMiles = 1.5
    /// Dinner starts this long before the event.
    static let leadMinutes = 90
    static let maxPicks = 3
    /// Nearest rows asked for, so the open-at-dinner cut still has a choice.
    static let scanLimit = 60

    /// When the event and its dinner start.
    struct Slot: Equatable {
        let startsAt: Date
        let dinnerAt: Date
    }

    /// Nil when there is no dinner to suggest: the event is called off, has
    /// no announced time or no pin, starts in the daytime, or dinner time has
    /// gone by.
    static func slot(for event: Event, now: Date) -> Slot? {
        guard !event.isCalledOff, event.hasSpecificTime, venue(of: event) != nil,
              let start = event.startInstant,
              DesMoinesTime.calendar.component(.hour, from: start) >= Event.eveningStartHour else { return nil }
        let dinnerAt = start.addingTimeInterval(-Double(leadMinutes) * 60)
        return dinnerAt > now ? Slot(startsAt: start, dinnerAt: dinnerAt) : nil
    }

    /// Up to `maxPicks` restaurants within `maxMiles`, nearest first. "Closing
    /// soon" is not a dinner, and unknown hours are not a claim to print.
    static func picks(for event: Event, from restaurants: [Restaurant], now: Date) -> [DinnerPick] {
        guard let slot = Self.slot(for: event, now: now), let venue = Self.venue(of: event) else { return [] }
        var seen: Set<String> = []
        let open = restaurants.compactMap { restaurant -> DinnerPick? in
            guard restaurant.isMerged != true, let place = location(restaurant.coordinate) else { return nil }
            let miles = venue.distance(from: place) / 1609.344
            guard miles <= maxMiles, isOpen(restaurant, at: slot.dinnerAt, now: now),
                  seen.insert(restaurant.id).inserted else { return nil }
            return DinnerPick(restaurant: restaurant, distanceMiles: miles)
        }
        return Array(open.sorted { $0.distanceMiles < $1.distanceMiles }.prefix(maxPicks))
    }

    /// "0.3 mi", or "under 0.1 mi" so a same-block pair never reads "0.0 mi".
    static func milesText(_ miles: Double) -> String {
        miles < 0.1 ? "under 0.1 mi" : String(format: "%.1f mi", miles)
    }

    private static func isOpen(_ restaurant: Restaurant, at dinnerAt: Date, now: Date) -> Bool {
        if let opens = DateParser.parse(restaurant.openingDate), opens > now { return false }
        if case .open = restaurant.openStatus(at: dinnerAt) { return true }
        return false
    }

    static func venue(of event: Event) -> CLLocation? { location(event.coordinate) }

    /// Nil for the 0,0 a failed geocode writes.
    private static func location(_ coordinate: CLLocationCoordinate2D?) -> CLLocation? {
        guard let coordinate, coordinate.latitude != 0 || coordinate.longitude != 0 else { return nil }
        return CLLocation(latitude: coordinate.latitude, longitude: coordinate.longitude)
    }
}

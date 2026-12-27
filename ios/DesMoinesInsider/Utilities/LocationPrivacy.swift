import Foundation
import CoreLocation

/// Coarsens a coordinate before it leaves the device (IOS-DD-MAP-15).
///
/// The map sent the raw fix to the nearby RPCs, which is the user's position
/// to a few metres in every request log. Two decimals is about 1.1 km of
/// latitude, plenty for "what's within 30 miles", and matches the web's
/// roundCoordinate (src/lib/nearMeOrigins.ts). The precise fix stays on the
/// device, where LocationService uses it for distance labels.
enum LocationPrivacy {
    static func coarse(_ value: Double) -> Double {
        (value * 100).rounded() / 100
    }

    /// The position a request may carry, or nil. Used by the assistant and
    /// Surprise Me, which both used to send the raw fix whenever iOS allowed
    /// location, whatever the in-app "Location Data" switch said. `switchedOn`
    /// is false until the user turns it on, so never asked means no.
    static func outgoing(_ fix: CLLocation?, authorized: Bool, switchedOn: Bool) -> CLLocation? {
        guard authorized, switchedOn, let fix else { return nil }
        return CLLocation(
            latitude: coarse(fix.coordinate.latitude),
            longitude: coarse(fix.coordinate.longitude)
        )
    }

    /// `outgoing` for the current fix, permission and switch.
    @MainActor
    static var currentOutgoing: CLLocation? {
        let service = LocationService.shared
        return outgoing(
            service.userLocation,
            authorized: LocationService.isAuthorized(service.authorizationStatus),
            switchedOn: ConsentService.shared.locationConsent
        )
    }

    /// Whether to offer "Use my location": the question asks for it, iOS
    /// allows it, and only the in-app switch is in the way.
    static func offersLocation(for question: String, authorized: Bool, switchedOn: Bool) -> Bool {
        authorized && !switchedOn && asksNearMe(question)
    }

    static func asksNearMe(_ question: String) -> Bool {
        question.lowercased()
            .split(whereSeparator: { !$0.isLetter })
            .joined(separator: " ")
            .range(of: #"\bnear(by)? me\b"#, options: .regularExpression) != nil
    }
}

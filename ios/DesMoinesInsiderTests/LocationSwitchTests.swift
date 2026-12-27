import XCTest
import CoreLocation
@testable import DesMoinesInsider

/// The "Location Data" switch did nothing outside the EU: the ribbon sent the
/// user's position to the weather host and the assistant got the raw fix
/// whenever iOS allowed location.
final class LocationSwitchTests: XCTestCase {

    private let fix = CLLocation(latitude: 41.612345, longitude: -93.698765)

    // MARK: - What a request may carry

    func testNothingIsSentWhileTheSwitchIsOff() {
        XCTAssertNil(LocationPrivacy.outgoing(fix, authorized: true, switchedOn: false))
    }

    func testNeverAskedCountsAsOff() throws {
        // The switch is read with UserDefaults.bool, which is false for a key
        // nobody wrote.
        let defaults = try XCTUnwrap(UserDefaults(suiteName: "LocationSwitchTests"))
        defaults.removePersistentDomain(forName: "LocationSwitchTests")
        XCTAssertNil(LocationPrivacy.outgoing(
            fix, authorized: true, switchedOn: defaults.bool(forKey: "gdpr_consent_location")
        ))
    }

    func testTheSwitchDoesNotOverrideIOS() {
        XCTAssertNil(LocationPrivacy.outgoing(fix, authorized: false, switchedOn: true))
        XCTAssertNil(LocationPrivacy.outgoing(nil, authorized: true, switchedOn: true))
    }

    func testTheSentPositionIsRounded() throws {
        let sent = try XCTUnwrap(LocationPrivacy.outgoing(fix, authorized: true, switchedOn: true))
        XCTAssertEqual(sent.coordinate.latitude, 41.61, accuracy: 0.000001)
        XCTAssertEqual(sent.coordinate.longitude, -93.70, accuracy: 0.000001)
    }

    // MARK: - The offer in Ask Pulse

    func testTheOfferAppearsOnlyWhenTheSwitchIsWhatStopsNearMe() {
        XCTAssertTrue(LocationPrivacy.offersLocation(for: "tacos near me", authorized: true, switchedOn: false))
        XCTAssertFalse(LocationPrivacy.offersLocation(for: "tacos near me", authorized: true, switchedOn: true))
        XCTAssertFalse(LocationPrivacy.offersLocation(for: "tacos near me", authorized: false, switchedOn: false))
        XCTAssertFalse(LocationPrivacy.offersLocation(for: "tacos downtown", authorized: true, switchedOn: false))
    }

    func testNearMeIsReadAsWords() {
        XCTAssertTrue(LocationPrivacy.asksNearMe("What's fun Near Me tonight?"))
        XCTAssertTrue(LocationPrivacy.asksNearMe("patios near-me"))
        XCTAssertFalse(LocationPrivacy.asksNearMe("near Merle Hay Road"))
        XCTAssertFalse(LocationPrivacy.asksNearMe(""))
    }

    // MARK: - Weather

    func testTheWeatherRequestIsAlwaysForDowntown() throws {
        let url = try XCTUnwrap(WeatherService.requestURL())
        let items = try XCTUnwrap(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems)
        XCTAssertEqual(url.host, "api.open-meteo.com")
        XCTAssertEqual(items.first { $0.name == "latitude" }?.value, "41.59")
        XCTAssertEqual(items.first { $0.name == "longitude" }?.value, "-93.62")
        XCTAssertEqual(items.first { $0.name == "temperature_unit" }?.value, "fahrenheit")
    }
}

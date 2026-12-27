import XCTest
@testable import DesMoinesInsider

/// The detail screen's link button. The cases are those of eventOutboundLink
/// in src/lib/__tests__/eventSchema.test.ts.
final class EventOutboundLinkTests: XCTestCase {

    /// 2026-09-27, 10 AM Central.
    private let now = Date(timeIntervalSince1970: 1_790_521_200)
    private let target = "https://www.ticketmaster.com/some-show-waukee-iowa-10-12-2026/event/0600632DE1A4"
    private var redirect: String {
        let encoded = target.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
        return "https://ticketmaster.evyy.net/c/6430290/264167/4272?u=\(encoded)"
    }

    private func event(
        price: String?, source: String?, affiliate: String? = nil, broken: Bool? = nil,
        date: String = "2026-10-13T00:00:00Z"
    ) -> Event {
        var event = Event(id: "e1", title: "Some Show", date: date, price: price)
        event.sourceUrl = source
        event.affiliateUrl = affiliate
        event.sourceUrlBroken = broken
        return event
    }

    private func link(_ event: Event) -> EventOutboundLink? { EventOutboundLink(event: event, now: now) }

    func testAListingIsNamedForItsHost() {
        let found = link(event(price: "Varies", source: "https://www.catchdesmoines.com/event/x/123/"))
        XCTAssertEqual(found?.label, "Event listing on catchdesmoines.com")
        XCTAssertEqual(found?.sellsTickets, false)
        XCTAssertEqual(found?.isAffiliate, false)
    }

    func testAPaidPriceOnATicketingHostSellsTickets() {
        XCTAssertEqual(link(event(price: "$25", source: "https://www.ticketmaster.com/e/1"))?.label, "Get tickets")
        XCTAssertEqual(
            link(event(price: "$20-$45", source: "https://concerts.livenation.axs.com/x"))?.sellsTickets, true
        )
    }

    func testAFreeOrUnreadablePriceDoesNot() {
        XCTAssertEqual(
            link(event(price: "Free", source: "https://www.eventbrite.com/e/1"))?.label,
            "Event listing on eventbrite.com"
        )
        XCTAssertEqual(link(event(price: "TBD", source: "https://seatgeek.com/x"))?.sellsTickets, false)
        XCTAssertEqual(link(event(price: nil, source: "https://seatgeek.com/x"))?.sellsTickets, false)
    }

    func testALookAlikeHostIsNotATicketer() {
        XCTAssertEqual(link(event(price: "$25", source: "https://notticketmaster.com/x"))?.sellsTickets, false)
    }

    func testNoButtonForAnUnsafeBrokenOrMissingLink() {
        XCTAssertNil(link(event(price: "$25", source: "javascript:alert(1)")))
        XCTAssertNil(link(event(price: "$25", source: nil)))
        XCTAssertNil(link(event(price: "$25", source: target, affiliate: redirect, broken: true)))
    }

    func testAnAffiliateLinkIsJudgedByWhereItLands() {
        let direct = link(event(price: "$35", source: target, affiliate: redirect))
        XCTAssertEqual(direct?.url.absoluteString, redirect)
        XCTAssertEqual(direct?.label, "Get tickets")
        XCTAssertEqual(direct?.isAffiliate, true)

        let listing = link(event(price: "Varies", source: "https://www.vibrantmusichall.com/shows", affiliate: redirect))
        XCTAssertEqual(listing?.label, "Event listing on ticketmaster.com")
        XCTAssertEqual(listing?.isAffiliate, true)

        // An old row keeps the redirect in source_url.
        XCTAssertEqual(link(event(price: "$35", source: redirect))?.isAffiliate, true)
        XCTAssertEqual(link(event(price: "$35", source: redirect))?.label, "Get tickets")
    }

    func testNobodyIsSentToBuyTicketsToACalledOffOrFinishedShow() {
        for status in [EventStatus.cancelled, .postponed] {
            var off = event(price: "$25", source: target)
            off.eventStatus = status
            XCTAssertEqual(link(off)?.label, "Check the listing")
            XCTAssertEqual(link(off)?.sellsTickets, false)
        }
        let past = event(price: "$25", source: target, date: "2026-09-20T00:00:00Z")
        XCTAssertEqual(link(past)?.label, "Event listing on ticketmaster.com")
    }

    func testOnlyAStatedAmountIsAPrice() {
        for paid in ["$10", "$1,250", "$54.40-$89.40", "25", "10 - 20", "Free - $20", "From $20"] {
            XCTAssertTrue(EventOutboundLink.isPaid(paid), paid)
        }
        for not in [nil, "", "Free", "$0", "Free - $0", "Varies", "Summer 2026 Pass", "See website"] {
            XCTAssertFalse(EventOutboundLink.isPaid(not), not ?? "nil")
        }
    }

    // MARK: - Directions

    private func directions(venue: String?, location: String?, city: String?) -> String? {
        let event = Event(id: "e1", title: "Show", date: "2026-10-13T00:00:00Z", location: location, venue: venue, city: city)
        return event.directionsURL?.absoluteString
    }

    func testDirectionsByNameAreEncoded() {
        XCTAssertEqual(
            directions(venue: "Lefty's Live & Loud", location: "2307 University Ave #1", city: "Des Moines"),
            "https://maps.apple.com/?daddr=Lefty's%20Live%20%26%20Loud,%202307%20University%20Ave%20%231,%20Des%20Moines"
                + "&q=Lefty's%20Live%20%26%20Loud"
        )
    }

    func testThePlaceIsSaidOnce() {
        XCTAssertEqual(
            directions(venue: "Principal Park", location: "Principal Park, Des Moines, IA", city: "Des Moines"),
            "https://maps.apple.com/?daddr=Principal%20Park,%20Des%20Moines,%20IA&q=Principal%20Park"
        )
        XCTAssertEqual(
            directions(venue: "Noce", location: nil, city: "Des Moines"),
            "https://maps.apple.com/?daddr=Noce,%20Des%20Moines&q=Noce"
        )
    }

    func testNoDirectionsToNowhereInParticular() {
        XCTAssertNil(directions(venue: nil, location: "Des Moines", city: "Des Moines"))
        XCTAssertNil(directions(venue: nil, location: "Des Moines, IA", city: nil))
        XCTAssertNil(directions(venue: "TBA", location: nil, city: "Ankeny"))
        XCTAssertNil(directions(venue: nil, location: nil, city: nil))
    }

    func testAPinIsUsedWhenThereIsOne() {
        let event = Event(
            id: "e1", title: "Show", date: "2026-10-13T00:00:00Z", venue: "Noce", latitude: 41.58, longitude: -93.62
        )
        XCTAssertEqual(event.directionsURL?.absoluteString, "https://maps.apple.com/?daddr=41.58,-93.62&q=Noce")
    }
}

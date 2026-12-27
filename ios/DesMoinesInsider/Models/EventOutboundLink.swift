import Foundation

/// The detail screen's outbound button: where it goes and what it may promise.
/// A port of eventOutboundLink in src/lib/eventSchema.ts.
struct EventOutboundLink: Equatable {
    let url: URL
    /// "Get tickets", "Event listing on catchdesmoines.com", or "Check the
    /// listing" for an event that is off.
    let label: String
    /// True only when the label promises tickets.
    let sellsTickets: Bool
    /// An affiliate link, which needs the disclosure beside it.
    let isAffiliate: Bool

    /// Shown next to every affiliate link: the web's sentence.
    static let affiliateDisclosure =
        "Affiliate link: we may earn a commission if you buy tickets, at no extra cost to you."

    /// Redirect hosts that carry the real destination in `u`.
    private static let affiliateRedirectHosts: Set<String> = ["ticketmaster.evyy.net"]

    /// Hosts that sell tickets for what they list. A match is the host itself
    /// or a subdomain. iosEventDetailParity.test.ts fails when this and the
    /// web's TICKETING_HOSTS differ.
    static let ticketingHosts = [
        "ticketmaster.com",
        "seatgeek.com",
        "etix.com",
        "eventbrite.com",
        "axs.com",
        "iowawild.com",
        "theiowabarnstormers.com",
        "milb.com",
        "iowa.gleague.nba.com",
    ]

    /// Nil when there is no usable link: none at all, not a web link, or one
    /// the link checker found broken.
    ///
    /// "Get tickets" needs a stated paid price, a ticketing host and an event
    /// that is still to come. An affiliate link is preferred, and judged by
    /// where it lands rather than by the tracking domain.
    init?(event: Event, now: Date = Date()) {
        guard event.sourceUrlBroken != true else { return nil }
        let source = event.sourceUrl.flatMap { $0.safeWebURL }
        let affiliate = event.affiliateUrl.flatMap { $0.safeWebURL }
            ?? source.flatMap { Self.isAffiliateRedirect($0) ? $0 : nil }
        guard let url = affiliate ?? source,
              let host = Self.host(Self.affiliateTarget(url) ?? url) else { return nil }

        self.url = url
        isAffiliate = affiliate != nil
        let sells = Self.isPaid(event.price) && Self.isTicketingHost(host)
        sellsTickets = sells && !event.isCalledOff && !event.isPast(at: now)
        if event.isCalledOff {
            label = "Check the listing"
        } else {
            label = sellsTickets ? "Get tickets" : "Event listing on \(host)"
        }
    }

    // MARK: - Hosts

    private static func host(_ url: URL) -> String? {
        guard let host = url.host?.lowercased(), !host.isEmpty else { return nil }
        return host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
    }

    private static func isTicketingHost(_ host: String) -> Bool {
        ticketingHosts.contains { host == $0 || host.hasSuffix(".\($0)") }
    }

    private static func isAffiliateRedirect(_ url: URL) -> Bool {
        host(url).map { affiliateRedirectHosts.contains($0) } ?? false
    }

    /// Where an affiliate redirect lands, or nil when it is not one.
    static func affiliateTarget(_ url: URL) -> URL? {
        guard isAffiliateRedirect(url) else { return nil }
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems
        guard let target = items?.first(where: { $0.name == "u" })?.value.flatMap({ URL(string: $0) }),
              target.isSafeWebLink else { return nil }
        return target
    }

    // MARK: - Price

    /// A stated amount above zero, as parseEventPrice in src/lib/eventOffers.ts
    /// calls "fixed" or "range". A number counts only after "$", or when the
    /// whole price is a number or a numeric range, so "Summer 2026 Pass" is
    /// not a $2,026 ticket.
    static func isPaid(_ price: String?) -> Bool {
        amounts(in: price ?? "").contains { $0 > 0 }
    }

    /// Above this the number is a year or a phone number, not a price.
    private static let maxPlausiblePrice = 100_000.0

    private static func amounts(in raw: String) -> [Double] {
        func values(_ pattern: String, in s: String) -> [Double] {
            var found: [Double] = []
            var rest = s[...]
            while let match = rest.range(of: pattern, options: .regularExpression) {
                let digits = rest[match].filter { $0.isASCII && ($0.isNumber || $0 == ".") }
                if let value = Double(digits), value <= maxPlausiblePrice { found.append(value) }
                rest = rest[match.upperBound...]
            }
            return found
        }
        let tagged = values(#"\$\s*[0-9][0-9,]*(\.[0-9]{1,2})?"#, in: raw)
        if !tagged.isEmpty { return tagged }

        let bare = raw.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: ",", with: "")
        let number = #"[0-9]+(\.[0-9]{1,2})?"#
        let whole = "^\(number)(\\s*[-\\u2010-\\u2015]\\s*\(number))?$"
        guard bare.range(of: whole, options: .regularExpression) != nil else { return [] }
        return values(number, in: bare)
    }
}

// MARK: - Directions

extension Event {
    /// Words in a venue or address that name no place to drive to.
    private static let notAPlace: Set<String> = [
        "", "des moines", "des moines ia", "des moines iowa", "des moines metro", "iowa", "downtown", "downtown des moines",
        "tba", "tbd", "various", "various locations", "multiple locations", "online", "virtual",
    ]

    private static func placeKey(_ s: String) -> String {
        s.lowercased().split { !$0.isLetter && !$0.isNumber }.joined(separator: " ")
    }

    /// Apple Maps directions: the pin when there is one, else the venue with
    /// its address or city. Nil when all the row says is "Des Moines".
    var directionsURL: URL? {
        let base = "https://maps.apple.com/"
        let name = venue ?? displayLocation
        if let coordinate {
            return Restaurant.directionsURL(name: name, coordinate: coordinate, address: "", base: base)
        }
        let trimmed = [venue, location].map { ($0 ?? "").trimmingCharacters(in: .whitespacesAndNewlines) }
        let places = trimmed.filter { !Self.notAPlace.contains(Self.placeKey($0)) }
        guard let first = places.first else { return nil }
        // An address that already names the venue says it once.
        var parts = places.count == 2 && Self.placeKey(places[1]).contains(Self.placeKey(first)) ? [places[1]] : places
        let town = (city ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let said = parts.map(Self.placeKey).joined(separator: " ")
        if !town.isEmpty {
            if !said.contains(Self.placeKey(town)) { parts.append(town) }
        } else if !said.contains("des moines") {
            // Without a town Maps may answer with the same venue name in
            // another state.
            parts.append("Iowa")
        }
        return Restaurant.directionsURL(name: name, coordinate: nil, address: parts.joined(separator: ", "), base: base)
    }

    // MARK: - Description

    /// Whether the text shown under "About" was written or rewritten by a
    /// model, which the screen says.
    var descriptionIsAIWritten: Bool {
        let shown = displayDescription
        guard !shown.isEmpty else { return false }
        return shown == enhancedDescription || shown == aiWriteup
    }

    /// `displayDescription` without markdown marks or model labels.
    var plainDescription: String { AIText.plain(displayDescription) }
}

import Foundation

/// One place whose captured menu lists the dish, a row of the `search_dishes`
/// function. Dated by when the menu was captured, because a menu goes stale.
struct DishMatch: Identifiable, Decodable {
    let restaurant: Restaurant
    let dish: String
    let section: String?
    /// Nil when the menu is too old for its prices to be repeated.
    let price: String?
    let capturedAt: String?
    /// Dishes on this menu that matched, this one included.
    let matchCount: Int

    var id: String { restaurant.id }

    init(restaurant: Restaurant, dish: String, section: String? = nil, price: String? = nil, capturedAt: String? = nil, matchCount: Int = 1) {
        self.restaurant = restaurant
        self.dish = dish
        self.section = section
        self.price = price
        self.capturedAt = capturedAt
        self.matchCount = matchCount
    }

    private enum CodingKeys: String, CodingKey {
        case restaurantData = "restaurant_data"
        case itemName = "item_name"
        case sectionName = "section_name"
        case price
        case capturedAt = "captured_at"
        case matchCount = "match_count"
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        restaurant = try c.decode(Restaurant.self, forKey: .restaurantData)
        dish = try c.decode(String.self, forKey: .itemName)
        section = try? c.decodeIfPresent(String.self, forKey: .sectionName)
        // Menu prices are stored as text ("Market Price", "$12-15"); a number
        // is accepted too.
        if let text = try? c.decodeIfPresent(String.self, forKey: .price) {
            price = Self.priceText(text)
        } else if let number = try? c.decodeIfPresent(Double.self, forKey: .price) {
            price = String(format: "$%.2f", number)
        } else {
            price = nil
        }
        capturedAt = try? c.decodeIfPresent(String.self, forKey: .capturedAt)
        matchCount = (try? c.decodeIfPresent(Int.self, forKey: .matchCount)) ?? 1
    }

    /// One unreadable row must not lose the rest.
    struct Lossy: Decodable {
        let match: DishMatch?
        init(from decoder: Decoder) throws {
            match = try? DishMatch(from: decoder)
        }
    }

    /// The menu's own words, with a dollar sign on a bare number.
    static func priceText(_ raw: String) -> String? {
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return nil }
        return Double(text) == nil ? text : "$\(text)"
    }

    /// "menu from Oct 11, 2026", or nil when the date is unreadable.
    var menuDateText: String? {
        DateParser.parse(capturedAt).map { "menu from \(HoursTrust.dayText($0))" }
    }

    /// "and 3 more" when the menu had other matches.
    var moreText: String? {
        matchCount > 1 ? "and \(matchCount - 1) more" : nil
    }

    // MARK: - What the section shows

    static let maxShown = 5
    /// All the function will return. Areas and open-first are applied here on
    /// the device, so a short list of the metro's most popular places would
    /// answer "nobody in Ankeny" when somebody does.
    static let fetchLimit = 200

    /// The rows to show: not shut, in the selected areas, open now first, the
    /// server's order kept within each band.
    static func arranged(_ matches: [DishMatch], areas: [LocationArea], at date: Date) -> [DishMatch] {
        let eligible = matches.filter { match in
            let r = match.restaurant
            guard !r.isShut else { return false }
            return areas.isEmpty || areas.contains {
                $0.containsRestaurant(city: r.city, location: r.location, latitude: r.latitude, longitude: r.longitude)
            }
        }
        let open = eligible.filter { $0.restaurant.openStatus(at: date).isOpen }
        let rest = eligible.filter { !$0.restaurant.openStatus(at: date).isOpen }
        return Array((open + rest).prefix(maxShown))
    }
}

import Foundation

/// Where a restaurant's text came from and whether AI text is still fresh
/// enough to show. Mirrors src/lib/restaurantCopy.ts.
enum RestaurantCopy {
    /// Dated AI text older than this is hidden until it is written again.
    static let aiMaxAgeDays = 365

    /// The label beside About, or nil when the source was never recorded.
    static func sourceLabel(_ source: String?) -> String? {
        switch source {
        case .some("google"): return "From Google"
        case .some("restaurant"): return "From the restaurant"
        case .some("editor"): return "From our editors"
        case .some("ai"): return "AI-assisted"
        default: return nil
        }
    }

    /// Undated text (written before the date was recorded) is shown and says
    /// so; dated text over a year old is not.
    static func aiIsFresh(generatedAt: String?, at date: Date) -> Bool {
        guard let generated = DateParser.parse(generatedAt) else { return true }
        return date.timeIntervalSince(generated) <= Double(aiMaxAgeDays) * 86_400
    }

    static func generatedLine(_ generatedAt: String?) -> String {
        guard let generated = DateParser.parse(generatedAt) else { return "Generation date not recorded" }
        return "Generated \(HoursTrust.dayText(generated))"
    }
}

extension Restaurant {
    /// The About text and its source label. Never `ai_writeup`, which has a
    /// labelled block of its own. A description a model wrote is AI text too,
    /// so a shut place does not show it.
    var aboutText: String? {
        if isShut, descriptionSource == "ai" { return nil }
        guard let text = description?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { return nil }
        return text
    }

    /// The AI write-up, when it may be shown.
    func visibleWriteup(at date: Date) -> String? {
        guard !isShut, RestaurantCopy.aiIsFresh(generatedAt: writeupGeneratedAt, at: date),
              let text = aiWriteup?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { return nil }
        return text
    }

    /// Whether the AI-drafted local guide may be shown.
    func showsLocalGuide(at date: Date) -> Bool {
        !isShut && RestaurantCopy.aiIsFresh(generatedAt: geoGeneratedAt, at: date)
    }
}

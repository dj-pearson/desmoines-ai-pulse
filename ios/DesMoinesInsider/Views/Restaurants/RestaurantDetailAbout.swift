import SwiftUI

/// About, with where the text came from, then the AI write-up in a block of
/// its own. The write-up used to be printed as the plain "About" text, so
/// readers took generated copy for the restaurant's own words.
struct RestaurantDetailAbout: View {
    let restaurant: Restaurant
    var now: Date = .now

    var body: some View {
        if let about = restaurant.aboutText {
            VStack(alignment: .leading, spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("About")
                        .font(.title3.bold())
                        .accessibilityAddTraits(.isHeader)
                    if let source = RestaurantCopy.sourceLabel(restaurant.descriptionSource) {
                        Text(source)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
                ClampedText(text: about, subject: restaurant.name)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding()
        }

        if let writeup = restaurant.visibleWriteup(at: now) {
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 8) {
                    // The web's heading for the same text.
                    Text("Our take")
                        .font(.title3.bold())
                        .accessibilityAddTraits(.isHeader)
                    Spacer(minLength: 0)
                    AIAssistedBadge(subject: "write-up")
                }
                ClampedText(text: writeup, subject: "our take on \(restaurant.name)")
                Text(RestaurantCopy.generatedLine(restaurant.writeupGeneratedAt))
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding()
        }
    }
}

/// Body text cut to four lines with a More button when it is long.
private struct ClampedText: View {
    let text: String
    let subject: String

    @State private var isExpanded = false

    private static let clampLength = 240

    var body: some View {
        let isLong = text.count > Self.clampLength
        VStack(alignment: .leading, spacing: 10) {
            Text(text)
                .font(.body)
                .foregroundStyle(.secondary)
                .lineSpacing(4)
                .lineLimit(isLong && !isExpanded ? 4 : nil)

            if isLong {
                Button(isExpanded ? "Less" : "More") {
                    withAnimation(.easeInOut(duration: 0.2)) { isExpanded.toggle() }
                }
                .font(.subheadline.weight(.semibold))
                .minHitTarget()
                .accessibilityLabel(isExpanded ? "Show less" : "Read more about \(subject)")
            }
        }
    }
}

#Preview {
    var restaurant = Restaurant.preview
    restaurant.descriptionSource = "google"
    restaurant.aiWriteup = "A late-night burger bar with a horror theme."
    return ScrollView { RestaurantDetailAbout(restaurant: restaurant) }
}

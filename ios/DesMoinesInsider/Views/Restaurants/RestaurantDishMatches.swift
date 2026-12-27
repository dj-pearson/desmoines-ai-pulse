import SwiftUI

/// "On menus we've captured": places whose stored menu lists what was
/// searched, above the ordinary results. Each row carries the date of its
/// menu, because a captured menu goes stale.
struct RestaurantDishMatches: View {
    let matches: [DishMatch]
    let failed: Bool
    let now: Date
    let onRetry: () -> Void

    var body: some View {
        if !matches.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                Text("On menus we've captured")
                    .font(.headline)
                    .accessibilityAddTraits(.isHeader)
                    .padding(.bottom, 4)
                ForEach(matches) { match in
                    NavigationLink(value: match.restaurant) {
                        row(match)
                    }
                    .buttonStyle(.plain)
                    if match.id != matches.last?.id { Divider() }
                }
            }
            .frame(maxWidth: 720, alignment: .leading)
            .frame(maxWidth: .infinity)
        } else if failed {
            HStack(spacing: 8) {
                Text("Couldn't check menus.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                Button("Retry", action: onRetry)
                    .font(.caption.weight(.semibold))
                    .minHitTarget()
                    .accessibilityLabel("Retry checking menus")
                Spacer(minLength: 0)
            }
        }
    }

    private func row(_ match: DishMatch) -> some View {
        HStack(alignment: .center, spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(match.dish)
                        .font(.subheadline.weight(.semibold))
                    Spacer(minLength: 0)
                    if let price = match.price {
                        Text(price)
                            .font(.subheadline)
                    }
                }
                Text(match.restaurant.name)
                    .font(.subheadline)
                Text(details(match))
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Image(systemName: "chevron.right")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
                .accessibilityHidden(true)
        }
        .multilineTextAlignment(.leading)
        .padding(.vertical, 10)
        .frame(minHeight: 44)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    /// Status, the menu's date and how many more dishes matched.
    private func details(_ match: DishMatch) -> String {
        let r = match.restaurant
        return [r.lifecycleLabel(at: now) ?? r.hoursLine(at: now), match.menuDateText, match.moreText]
            .compactMap { $0 }
            .joined(separator: " · ")
    }
}

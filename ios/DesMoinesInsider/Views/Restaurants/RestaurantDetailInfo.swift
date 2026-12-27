import SwiftUI

/// Info section: rating, open status, price, address and distance. The text
/// is RestaurantDetailAbout.
///
/// Phone, website and directions moved to RestaurantDetailActions; they were
/// shown twice (IOS-DD-RESTAURANTS-10). The Status row that printed
/// "Opening_Soon" with a green check is replaced by the banner in
/// RestaurantDetailView (IOS-DD-RESTAURANTS-06).
struct RestaurantDetailInfo: View {
    let restaurant: Restaurant
    var now: Date = .now

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            // Rating & Price
            HStack(alignment: .top, spacing: 16) {
                if let rating = restaurant.rating {
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 2) {
                            ForEach(1...5, id: \.self) { star in
                                Image(systemName: Double(star) <= rating ? "star.fill" : (Double(star) - 0.5 <= rating ? "star.leadinghalf.filled" : "star"))
                                    .font(.system(size: 14))
                                    // The half star is yellow too; it was grey.
                                    .foregroundStyle(Double(star) - 0.5 <= rating ? .yellow : .gray.opacity(0.3))
                            }
                        }
                        .accessibilityHidden(true)
                        // Whose rating, from how many, and as of when: 4.8
                        // from 3 reviews is not 4.8 from 900.
                        if let source = restaurant.ratingSourceText {
                            Text(source)
                                .font(.subheadline.weight(.semibold))
                        }
                        if let checked = restaurant.ratingCheckedText {
                            Text(checked)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(ratingAccessibilityLabel(rating))
                }

                if let price = restaurant.priceRange, !price.isEmpty {
                    Text(price)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .accessibilityLabel(Restaurant.spokenPrice(price) ?? price)
                }

                Spacer()

                // Only sponsored rows carry is_featured since 20260902000004;
                // "Featured" called a paid placement an editorial pick
                // (IOS-DD-RESTAURANTS-08).
                if restaurant.isActivelySponsored {
                    Label("Sponsored", systemImage: "megaphone")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(.secondary)
                }
            }

            // Open status from hours_json, when known and the place is open
            // for business (the banner covers the rest). On a holiday an
            // "open" is only the usual hours, so it says that, in a neutral
            // colour.
            if restaurant.lifecycle == .open || restaurant.lifecycle == .newlyOpened,
               let line = restaurant.detailHoursLine(at: now) {
                let style = hoursStyle
                HStack(alignment: .top, spacing: 10) {
                    Image(systemName: style.icon)
                        .font(.title3)
                        .foregroundStyle(style.tint)
                        .frame(width: 28)
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(line)
                            .font(.subheadline.weight(.medium))
                        if let trust = HoursTrust.trustLine(hours: restaurant.hoursJson, at: now) {
                            Text(trust)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                }
                .accessibilityElement(children: .combine)
            }

            Divider()

            // Location
            if !restaurant.displayLocation.isEmpty {
                HStack(spacing: 10) {
                    Image(systemName: "mappin.circle.fill")
                        .font(.title3)
                        .foregroundStyle(.red)
                        .frame(width: 28)
                        .accessibilityHidden(true)

                    Text(restaurant.displayLocation)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .textSelection(.enabled)
                }
            }

            // Distance
            if let coord = restaurant.coordinate,
               let distance = LocationService.shared.formattedDistance(from: coord) {
                HStack(spacing: 10) {
                    Image(systemName: "location.fill")
                        .font(.title3)
                        .foregroundStyle(.blue)
                        .frame(width: 28)
                        .accessibilityHidden(true)
                    Text(distance)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
            }

            // A number that cannot be dialled (see Restaurant.dialURL) is
            // still worth reading, so it shows here as plain text.
            if let phone = restaurant.phone, !phone.isEmpty, restaurant.callURL == nil {
                HStack(spacing: 10) {
                    Image(systemName: "phone.fill")
                        .font(.title3)
                        .foregroundStyle(.secondary)
                        .frame(width: 28)
                        .accessibilityHidden(true)
                    Text(phone)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .textSelection(.enabled)
                }
            }
        }
        .padding()
    }

    private var hoursStyle: (icon: String, tint: Color) {
        if restaurant.unconfirmedHoliday(at: now) != nil { return ("clock", .secondary) }
        return restaurant.openStatus(at: now).isOpen
            ? ("clock.badge.checkmark", .green)
            : ("clock.badge.xmark", .red)
    }

    private func ratingAccessibilityLabel(_ rating: Double) -> String {
        var label = "Rated \(String(format: "%.1f", rating)) out of 5 on Google"
        if let count = restaurant.googleReviewCount, count > 0 {
            label += ", \(count) review\(count == 1 ? "" : "s")"
        }
        if let checked = restaurant.ratingCheckedText { label += ", \(checked)" }
        return label
    }
}

#Preview {
    RestaurantDetailInfo(restaurant: .preview)
}

import SwiftUI

/// Location, price, distance, and description sections for an event.
struct EventDetailInfo: View {
    let event: Event

    @Environment(\.openURL) private var openURL

    /// The web's sentence (EventDetails.tsx).
    private static let aiExplanation =
        "This description was rewritten or expanded with AI from the source listing. Check times and prices with the source."

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            locationRow

            Divider()

            priceRow

            distanceRow
        }
        .padding()

        descriptionSection
    }

    // MARK: - Location

    /// Location — grouped so VoiceOver reads venue + address together.
    private var locationRow: some View {
        HStack(spacing: 10) {
            Image(systemName: "mappin.circle.fill")
                .font(.title3)
                .foregroundStyle(.red)
                .frame(width: 28)
                .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: 2) {
                if let venue = event.venue {
                    Text(venue)
                        .font(.subheadline.weight(.semibold))
                }
                if let location = event.location, !location.isEmpty {
                    Text(location)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
                if let city = event.city {
                    Text(city)
                        .font(.caption)
                        .foregroundStyle(.tertiary)
                }
            }
            .accessibilityElement(children: .combine)

            Spacer()

            // By the pin, or by name and address when the row has none.
            if let url = event.directionsURL {
                Button {
                    UIImpactFeedbackGenerator(style: .light).impactOccurred()
                    openURL(url)
                } label: {
                    Image(systemName: "arrow.triangle.turn.up.right.circle.fill")
                        .font(.title2)
                        .foregroundStyle(.blue)
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel("Get directions to \(event.venue ?? event.displayLocation)")
            }
        }
    }

    // MARK: - Price

    /// Price — icon + text so colour is not the only differentiator.
    private var priceRow: some View {
        HStack(spacing: 10) {
            Image(systemName: "ticket.fill")
                .font(.title3)
                .foregroundStyle(.green)
                .frame(width: 28)
                .accessibilityHidden(true)

            // One definition of free, shared with the Free filter
            // (IOS-DD-EVENTS-06). Nil means not listed, which is not free.
            switch Event.isFreePrice(event.price) {
            case .some(true):
                Label("Free Event", systemImage: "checkmark.seal.fill")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.green)
            case .some(false):
                Text(event.price?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "")
                    .font(.subheadline.weight(.semibold))
            case .none:
                Text("Price not listed")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
        }
    }

    // MARK: - Distance

    @ViewBuilder
    private var distanceRow: some View {
        if let coord = event.coordinate,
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
            .accessibilityElement(children: .combine)
            .accessibilityLabel("\(distance) away")
        }
    }

    // MARK: - Description

    private var descriptionSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            if !event.displayDescription.isEmpty {
                AIAssistedHeading(
                    title: "About",
                    explanation: event.descriptionIsAIWritten ? Self.aiExplanation : nil
                )
                PlainTextBlocks(event.displayDescription)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding()
    }
}

#Preview {
    EventDetailInfo(event: .preview)
}

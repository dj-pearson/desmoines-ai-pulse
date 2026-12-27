import SwiftUI

/// The other upcoming dates of a repeating event, each opening its own page.
/// Renders nothing when there are none.
struct EventOtherDates: View {
    let dates: [Event]
    /// This event is over, so these are where the next one is.
    let isPast: Bool

    var body: some View {
        if !dates.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                Text(isPast ? "Next dates" : "Other dates")
                    .font(.title3.bold())
                    .accessibilityAddTraits(.isHeader)
                    .padding(.horizontal)

                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(dates) { date in
                            NavigationLink(value: date) { chip(date) }
                                .buttonStyle(.plain)
                                .accessibilityHint("Opens this date")
                        }
                    }
                    .padding(.horizontal)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.top, 20)
        }
    }

    private func chip(_ event: Event) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(Self.label(event))
                .font(.subheadline.weight(.medium))
            if let status = event.status.label {
                Label(status, systemImage: event.status.icon)
                    .font(.caption.weight(.semibold))
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .frame(minHeight: 44)
        .background(Color(.systemGray6), in: RoundedRectangle(cornerRadius: PremiumTokens.cornerMd))
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    /// "Wed, Jan 14 at 7:00 PM", or the day alone when no time is announced.
    static func label(_ event: Event) -> String {
        guard let start = event.startInstant else { return "Date to be announced" }
        guard event.hasSpecificTime else { return DesMoinesTime.words(start, "EEE, MMM d") }
        return DesMoinesTime.words(start, "EEE, MMM d 'at' h:mm a") + DesMoinesTime.zoneSuffix(at: start)
    }
}

/// Up to three restaurants near the venue that are open 90 minutes before an
/// evening event (DinnerBeforeShow in src/components/NearbyContent.tsx).
/// Renders nothing when there is no dinner to suggest.
struct EventDinnerBefore: View {
    let event: Event
    let restaurants: [Restaurant]

    var body: some View {
        let now = Date()
        let picks = DinnerBeforeShow.picks(for: event, from: restaurants, now: now)

        if let slot = DinnerBeforeShow.slot(for: event, now: now), !picks.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                Text("Dinner before the show")
                    .font(.title3.bold())
                    .accessibilityAddTraits(.isHeader)

                Text(Self.explanation(slot))
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)

                VStack(spacing: 0) {
                    ForEach(picks) { pick in
                        if pick.id != picks.first?.id { Divider() }
                        NavigationLink(value: pick.restaurant) { row(pick) }
                            .buttonStyle(.plain)
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal)
            .padding(.top, 20)
        }
    }

    static func explanation(_ slot: DinnerBeforeShow.Slot) -> String {
        "Open at \(DesMoinesTime.words(slot.dinnerAt, "h:mm a")) CT, \(DinnerBeforeShow.leadMinutes) minutes before the "
            + "\(DesMoinesTime.words(slot.startsAt, "h:mm a")) start. Straight-line distance from the venue."
    }

    private func row(_ pick: DinnerPick) -> some View {
        let detail = [pick.restaurant.cuisine, pick.restaurant.priceRange]
            .compactMap { $0 }
            .filter { !$0.isEmpty }
            .joined(separator: " - ")
        return HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(pick.restaurant.name)
                    .font(.subheadline.weight(.semibold))
                    .multilineTextAlignment(.leading)
                if !detail.isEmpty {
                    Text(detail)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
            }
            Spacer(minLength: 0)
            Text(DinnerBeforeShow.milesText(pick.distanceMiles))
                .font(.subheadline)
                .monospacedDigit()
                .foregroundStyle(.secondary)
            Image(systemName: "chevron.right")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.tertiary)
                .accessibilityHidden(true)
        }
        .padding(.vertical, 10)
        .frame(minHeight: 44)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

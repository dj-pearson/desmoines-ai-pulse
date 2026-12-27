import SwiftUI

/// Hero image with category badge, title overlay, and date/time section.
struct EventDetailHeader: View {
    let event: Event
    let onImageTap: () -> Void

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        VStack(spacing: 0) {
            heroImage
            // Above the date: the postponed sentence says "the date below".
            if let notice = event.status.notice {
                statusNotice(notice)
            }
            dateTimeSection
        }
    }

    // MARK: - Hero Image

    private var heroImage: some View {
        ZStack(alignment: .bottomLeading) {
            CachedAsyncImage(url: event.imageUrl) {
                ZStack {
                    Rectangle()
                        .fill(event.eventCategory.color.gradient)
                    Image(systemName: event.eventCategory.icon)
                        .font(.system(size: 64))
                        .foregroundStyle(.white.opacity(0.3))
                }
            }
            .frame(maxWidth: .infinity, minHeight: 300, maxHeight: 300)
            // Decorative — title is in the text overlay below; hide from VoiceOver
            .accessibilityHidden(true)

            // Layered scrim (matches PremiumTokens.imageScrim) + subtle
            // top-left highlight so imagery stays lively while the title
            // underneath stays legible.
            PremiumTokens.imageScrim

            LinearGradient(
                colors: [Color.white.opacity(0.18), .clear],
                startPoint: .topLeading,
                endPoint: .center
            )
            .frame(maxHeight: .infinity, alignment: .top)
            .blendMode(.plusLighter)
            .allowsHitTesting(false)

            // Title overlay on a glass panel for cohesion with list cards
            VStack(alignment: .leading, spacing: 8) {
                CategoryBadge(category: event.eventCategory)

                Text(event.title)
                    .font(.title2.bold())
                    .foregroundStyle(.white)
                    .lineLimit(3)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 12)
            .glassOverlay(cornerRadius: PremiumTokens.cornerLg, material: .ultraThinMaterial)
            .padding(16)
        }
        // clip the ZStack so neither the image nor overlays can push layout wider than screen
        .clipped()
        .onTapGesture {
            if event.imageUrl != nil {
                onImageTap()
            }
        }
    }

    // MARK: - Called off

    private func statusNotice(_ text: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Image(systemName: event.status.icon)
                .accessibilityHidden(true)
            Text(text)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .font(.subheadline.weight(.semibold))
        .foregroundStyle(.white)
        .padding(12)
        .background(PremiumTokens.calledOffFill, in: RoundedRectangle(cornerRadius: PremiumTokens.cornerMd))
        .padding(.horizontal)
        .padding(.top, 12)
        .accessibilityElement(children: .combine)
    }

    // MARK: - Date & Time

    /// The day, in Des Moines time (IOS-DD-EVENTS-05).
    private func dayText(_ date: Date) -> String {
        date.formatted(DesMoinesTime.style(.dateTime.weekday(.wide).month(.wide).day().year()))
    }

    /// The start time in Des Moines time, " CT" appended when the phone is on
    /// another zone; "Time TBA" when the row has no real start time, which
    /// used to print as 7:31 PM (the no-time marker) or 3:30 AM (SeatGeek).
    private func timeText(_ date: Date) -> String {
        guard event.hasSpecificTime else { return "Time TBA" }
        return date.formatted(DesMoinesTime.style(.dateTime.hour().minute()))
            + DesMoinesTime.zoneSuffix(at: date)
    }

    /// Everything the date block says, read once so the text and the VoiceOver
    /// label cannot disagree.
    private struct DateLines {
        let day: String
        let time: String
        let run: String?
        let movedFrom: String?
        let urgency: String?

        var spoken: String {
            var label = day + ", " + time
            if let run { label += ". \(run)" }
            if let movedFrom { label += ". \(movedFrom)" }
            if let urgency { label += ". \(urgency)" }
            return label
        }
    }

    private func dateLines(_ date: Date, now: Date) -> DateLines {
        DateLines(
            day: dayText(date),
            time: timeText(date),
            run: event.runLabel(at: now),
            movedFrom: event.movedFromDay(at: now).map { "Moved from \($0)" },
            urgency: event.urgency(at: now)
        )
    }

    /// Side by side, or stacked at accessibility text sizes where the urgency
    /// label would squeeze the date into a column of single words.
    private var dateLayout: AnyLayout {
        dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 10))
            : AnyLayout(HStackLayout(spacing: 10))
    }

    @ViewBuilder
    private var dateTimeSection: some View {
        // Date & Time — grouped so VoiceOver reads it as one element
        if let date = event.parsedDate {
            let lines = dateLines(date, now: Date())
            let layout = dateLayout
            layout {
                Image(systemName: "calendar")
                    .font(.title3)
                    .foregroundStyle(Color.accentColor)
                    .frame(width: 28)
                    .accessibilityHidden(true)

                dateText(lines)
                    .frame(maxWidth: .infinity, alignment: .leading)

                // Icon + text so urgency is not conveyed by colour alone
                if let badge = EventStateBadge(status: .scheduled, urgency: lines.urgency) {
                    badge
                }
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(lines.spoken)
            .padding([.horizontal, .top])
        }
    }

    private func dateText(_ lines: DateLines) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(lines.day)
                .font(.subheadline.weight(.semibold))
            Text(lines.time)
                .font(.subheadline)
                .foregroundStyle(.secondary)
            if let run = lines.run {
                Text(run)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            if let movedFrom = lines.movedFrom {
                Label(movedFrom, systemImage: "calendar.badge.exclamationmark")
                    .font(.subheadline.weight(.medium))
                    .padding(.top, 2)
            }
        }
    }
}

#Preview {
    EventDetailHeader(event: .preview, onImageTap: {})
}

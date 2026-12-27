import SwiftUI

/// Tickets or listing link, calendar and reminder.
///
/// "Get tickets" is the main action when the link really sells them. Any other
/// link is named for where it goes and sits below the calendar and reminder.
struct EventDetailActions: View {
    let event: Event
    let calendarAdded: Bool
    let isReminderSet: Bool
    var isArchived = false
    let onAddToCalendar: () -> Void
    let onToggleReminder: () -> Void

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    /// Nothing to plan for an event that is over or called off.
    private var available: EventActionAvailability {
        event.actionAvailability(reminderSet: isReminderSet, isArchived: isArchived)
    }

    /// Buttons side by side, or one per row at accessibility text sizes.
    private var rowLayout: AnyLayout {
        dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(spacing: 10))
            : AnyLayout(HStackLayout(spacing: 12))
    }

    var body: some View {
        // Content-supplied, so only plain web links get a button
        // (IOS-AUDIT-SEC-002); a link the checker found broken gets none.
        let link = EventOutboundLink(event: event)
        let sellsTickets = link?.sellsTickets ?? false
        let layout = rowLayout

        VStack(spacing: 10) {
            if let link, sellsTickets { outboundLink(link) }

            if available.calendar || available.reminder {
                layout {
                    if available.calendar { calendarButton(isPrimary: !sellsTickets) }
                    if available.reminder { reminderButton }
                }
            }

            if let link, !sellsTickets { outboundLink(link) }
        }
        .padding(.horizontal)
    }

    // MARK: - Link

    private func outboundLink(_ link: EventOutboundLink) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Link(destination: link.url) {
                ActionLabel(
                    title: link.label,
                    systemImage: link.sellsTickets ? "ticket.fill" : "safari",
                    style: link.sellsTickets ? .primary : .secondary
                )
            }
            .accessibilityLabel("\(link.label), \(event.title)")
            .accessibilityHint("Opens in Safari")

            if link.isAffiliate {
                Text(EventOutboundLink.affiliateDisclosure)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    // MARK: - Calendar

    /// Free for everyone: it was locked behind an "insider tips" paywall that
    /// never mentioned calendars, and calendar is not a PremiumFeature
    /// (IOS-DD-MONETIZATION-12).
    private func calendarButton(isPrimary: Bool) -> some View {
        Button {
            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
            onAddToCalendar()
        } label: {
            ActionLabel(
                title: calendarAdded ? "Added to Calendar" : "Add to Calendar",
                systemImage: calendarAdded ? "checkmark.circle.fill" : "calendar.badge.plus",
                style: isPrimary && !calendarAdded ? .primary : .secondary
            )
        }
        .disabled(calendarAdded)
        .accessibilityLabel(
            calendarAdded
                ? "\(event.title) added to calendar"
                : "Add \(event.title) to your calendar"
        )
        .accessibilityHint(calendarAdded ? "" : "Adds event to your iOS Calendar app")
    }

    // MARK: - Reminder

    /// Hidden once the event is over or called off: there is nothing left to
    /// remind about (IOS-DD-EVENTS-14). A set reminder stays visible so it can
    /// be cancelled. Icon and words carry the state.
    private var reminderButton: some View {
        Button {
            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
            onToggleReminder()
        } label: {
            ActionLabel(
                title: isReminderSet ? "Reminder Set" : "Remind Me",
                systemImage: isReminderSet ? "bell.fill" : "bell",
                style: .secondary
            )
        }
        .accessibilityLabel(
            isReminderSet
                ? "Cancel reminder for \(event.title)"
                : "Remind me about \(event.title)"
        )
        .accessibilityHint(reminderHint)
        .accessibilitySelected(isReminderSet)
    }

    private var reminderHint: String {
        if isReminderSet { return "Removes your notification" }
        return event.hasSpecificTime
            ? "Sends a notification before the event starts"
            : "Sends a notification that morning"
    }
}

/// The face of one action button.
private struct ActionLabel: View {
    enum Style { case primary, secondary }

    let title: String
    let systemImage: String
    let style: Style

    private var fill: Color { style == .primary ? .accentColor : Color(.systemGray5) }
    private var ink: Color { style == .primary ? .white : .primary }

    var body: some View {
        Label(title, systemImage: systemImage)
            .font(.subheadline.weight(.semibold))
            .multilineTextAlignment(.center)
            .frame(maxWidth: .infinity, minHeight: 44)
            .padding(.vertical, 2)
            .padding(.horizontal, 10)
            .background(fill, in: RoundedRectangle(cornerRadius: PremiumTokens.cornerMd))
            .foregroundStyle(ink)
            .contentShape(Rectangle())
    }
}

#Preview {
    EventDetailActions(
        event: .preview,
        calendarAdded: false,
        isReminderSet: false,
        onAddToCalendar: {},
        onToggleReminder: {}
    )
}

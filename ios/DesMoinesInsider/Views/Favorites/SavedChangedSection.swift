import SwiftUI

/// Saved events that changed since the user last looked, above the plan. One
/// line each, until "Got it" or the event is opened.
struct SavedChangedSection: View {
    let updates: [SavedEventUpdate]
    let onOpen: (Event) -> Void
    let onDismiss: () -> Void
    let onRemind: (Event) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Image(systemName: "arrow.triangle.2.circlepath")
                    .foregroundStyle(Color.accentColor)
                    .accessibilityHidden(true)
                Text("Changed")
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 8)
                Button("Got it", action: onDismiss)
                    .minHitTarget()
                    .accessibilityHint("Clears the list of changed events")
            }
            .font(.subheadline.weight(.semibold))

            VStack(spacing: 0) {
                ForEach(updates) { update in
                    if update.id != updates.first?.id { Divider() }
                    SavedChangedRow(update: update, onOpen: onOpen, onRemind: onRemind)
                }
            }
            .padding(.horizontal, 12)
            .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 14))
        }
        .padding(.horizontal)
    }
}

private struct SavedChangedRow: View {
    let update: SavedEventUpdate
    let onOpen: (Event) -> Void
    let onRemind: (Event) -> Void

    @State private var notifications = LocalNotificationService.shared
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    private var event: Event { update.event }
    private var reminderSet: Bool { notifications.isReminderSet(for: event.id) }

    /// Only a reminder that survived the reload is still set, and the reload
    /// has already moved it to the new time.
    private var reminderNote: String? {
        reminderSet && !event.isCalledOff ? "Your reminder is up to date." : nil
    }

    private var offersReminder: Bool {
        !reminderSet && event.actionAvailability(at: Date(), reminderSet: false).reminder
    }

    private var layout: AnyLayout {
        dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0))
            : AnyLayout(HStackLayout(spacing: 8))
    }

    var body: some View {
        let rowLayout = layout
        rowLayout {
            Button {
                onOpen(event)
            } label: {
                text
            }
            .buttonStyle(.plain)

            if offersReminder {
                Button("Remind me") { onRemind(event) }
                    .font(.subheadline.weight(.semibold))
                    .minHitTarget()
                    .accessibilityLabel("Remind me about \(event.title)")
            }
        }
    }

    /// One element: VoiceOver reads the title, then what changed.
    private var text: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(event.title)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.primary)
            Text(update.text)
                .font(.subheadline)
                .foregroundStyle(.primary)
            if let reminderNote {
                Text(reminderNote)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        }
        .multilineTextAlignment(.leading)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .padding(.vertical, 10)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

import SwiftUI

/// Standard full-width event card for the Events list.
///
/// IOS-IA-003: now a thin wrapper over the unified `ContentCard` (`.standard`
/// variant) so the visual + accessibility logic lives in exactly one place.
struct EventCardView: View {
    let event: Event
    /// "+3 more dates: Jan 14, ..." when this card stands for a repeating
    /// event (EventRepeats).
    var moreDates: String?
    /// Nil when the host has no toast; ContentCard then uses AppToastCenter
    /// rather than a `.constant(nil)` that drops every message (IOS-DD-SAVED-15).
    private let toast: Binding<ToastMessage?>?

    init(event: Event, moreDates: String? = nil, toast: Binding<ToastMessage?>? = nil) {
        self.event = event
        self.moreDates = moreDates
        self.toast = toast
    }

    var body: some View {
        ContentCard(cardData, variant: .standard, toast: toast)
    }

    private var cardData: ContentCardData {
        var data = event.cardData
        data.note = moreDates
        return data
    }
}

#Preview {
    EventCardView(event: .preview, moreDates: "+1 more date: Jan 14")
        .padding()
}

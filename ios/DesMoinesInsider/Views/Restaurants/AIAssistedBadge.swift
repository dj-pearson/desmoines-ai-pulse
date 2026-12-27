import SwiftUI

/// The "AI-assisted" label and its explanation, shared by the restaurant
/// write-up and the local guide.
struct AIAssistedBadge: View {
    /// What the explanation is about, for VoiceOver: "guide" or "write-up".
    let subject: String

    @State private var showDisclosure = false

    var body: some View {
        Button {
            showDisclosure = true
        } label: {
            Label("AI-assisted", systemImage: "info.circle")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(.secondary)
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .background(Color(.systemGray5), in: Capsule())
                .minHitTarget()
        }
        .buttonStyle(.plain)
        .accessibilityHint("Explains how this \(subject) was written")
        .popover(isPresented: $showDisclosure) {
            Text("Drafted with AI from public information. Check hours, prices and details with the restaurant.")
                .font(.subheadline)
                .padding()
                .frame(maxWidth: 280)
                .presentationCompactAdaptation(.popover)
        }
    }
}

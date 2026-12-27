import SwiftUI

/// The "AI-assisted" tag beside a heading over model-written copy. Tapping it
/// says what that means here.
struct AIAssistedLabel: View {
    let explanation: String

    @State private var showExplanation = false

    var body: some View {
        Button {
            showExplanation = true
        } label: {
            Label("AI-assisted", systemImage: "info.circle")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(.secondary)
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .background(Color(.systemGray5), in: Capsule())
                .frame(minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint("Explains how this was written")
        .popover(isPresented: $showExplanation) {
            Text(explanation)
                .font(.subheadline)
                .padding()
                .frame(maxWidth: 280)
                .presentationCompactAdaptation(.popover)
        }
    }
}

/// A section heading, with the tag when the copy under it is model-written.
/// The tag drops below the heading when they do not fit on one line.
struct AIAssistedHeading: View {
    let title: String
    /// Nil for copy a person wrote.
    let explanation: String?

    var body: some View {
        if let explanation {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) {
                    heading
                    Spacer(minLength: 0)
                    AIAssistedLabel(explanation: explanation)
                }
                VStack(alignment: .leading, spacing: 0) {
                    heading
                    AIAssistedLabel(explanation: explanation)
                }
            }
        } else {
            heading
        }
    }

    private var heading: some View {
        Text(title)
            .font(.title3.bold())
            .accessibilityAddTraits(.isHeader)
    }
}

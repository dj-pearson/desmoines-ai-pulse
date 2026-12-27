import SwiftUI

/// "Has this place closed? Report it", at the bottom of the detail screen.
struct RestaurantClosureReportLink: View {
    let restaurant: Restaurant

    @State private var showSheet = false

    var body: some View {
        // Already marked closed for good: nothing left to report.
        if restaurant.lifecycle != .closedPermanently {
            Button {
                showSheet = true
            } label: {
                Label("Has this place closed? Report it", systemImage: "flag")
                    .font(.subheadline.weight(.medium))
                    .frame(maxWidth: .infinity, minHeight: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .foregroundStyle(Color.accentColor)
            .padding(.horizontal)
            .padding(.vertical, 8)
            .sheet(isPresented: $showSheet) {
                RestaurantClosureReportSheet(restaurant: restaurant)
            }
        }
    }
}

private struct RestaurantClosureReportSheet: View {
    @State private var viewModel: RestaurantClosureReportViewModel
    @Environment(\.dismiss) private var dismiss

    init(restaurant: Restaurant) {
        _viewModel = State(wrappedValue: RestaurantClosureReportViewModel(restaurant: restaurant))
    }

    var body: some View {
        NavigationStack {
            Form {
                if viewModel.isSent {
                    Section {
                        Label {
                            Text(viewModel.successText)
                        } icon: {
                            Image(systemName: "checkmark.circle.fill")
                                .foregroundStyle(.green)
                                .accessibilityHidden(true)
                        }
                    }
                } else {
                    noteSection
                    if let error = viewModel.errorMessage {
                        Section {
                            Label {
                                Text(error)
                            } icon: {
                                Image(systemName: "exclamationmark.triangle.fill")
                                    .foregroundStyle(.orange)
                                    .accessibilityHidden(true)
                            }
                            .font(.subheadline)
                        }
                    }
                }
            }
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle("Report closed")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { sheetToolbar }
            .interactiveDismissDisabled(viewModel.isSending)
        }
        .presentationDetents([.medium, .large])
    }

    private var noteSection: some View {
        Section {
            TextField("What did you see? (optional)", text: $viewModel.note, axis: .vertical)
                .lineLimit(3...8)
                .disabled(viewModel.isSending)
                .accessibilityLabel("Note, optional")
        } header: {
            Text(viewModel.restaurantName)
        } footer: {
            Text("\(viewModel.note.count) of \(RestaurantClosureReportViewModel.noteLimit) characters")
        }
    }

    @ToolbarContentBuilder
    private var sheetToolbar: some ToolbarContent {
        if viewModel.isSent {
            ToolbarItem(placement: .confirmationAction) {
                Button("Done") { dismiss() }
            }
        } else {
            ToolbarItem(placement: .cancellationAction) {
                Button("Cancel") { dismiss() }
                    .disabled(viewModel.isSending)
            }
            ToolbarItem(placement: .confirmationAction) {
                if viewModel.isSending {
                    ProgressView()
                        .accessibilityLabel("Sending")
                } else {
                    Button("Send") { Task { await send() } }
                }
            }
        }
    }

    private func send() async {
        await viewModel.send()
        // The sheet changes under VoiceOver without moving focus.
        if viewModel.isSent {
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            AccessibilityNotification.Announcement(viewModel.successText).post()
        } else if let error = viewModel.errorMessage {
            UINotificationFeedbackGenerator().notificationOccurred(.error)
            AccessibilityNotification.Announcement(error).post()
        }
    }
}

#Preview {
    RestaurantClosureReportLink(restaurant: .preview)
}

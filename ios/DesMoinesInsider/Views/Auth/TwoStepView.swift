import SwiftUI

/// Asks for the authenticator code of an account with two-step sign-in. Shown
/// instead of the app until it passes.
struct TwoStepView: View {
    @State private var viewModel = TwoStepViewModel()
    @FocusState private var isCodeFocused: Bool

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    Text("Enter your code")
                        .font(.title2.bold())
                        .accessibilityAddTraits(.isHeader)
                    Text("This account uses two-step sign-in. Open your authenticator app and type the 6-digit code for Des Moines Insider.")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)

                    TextField("6-digit code", text: $viewModel.code)
                        .textContentType(.oneTimeCode)
                        .keyboardType(.numberPad)
                        .font(.title3.monospacedDigit())
                        .textFieldStyle(.glassInput)
                        .focused($isCodeFocused)
                        .accessibilityLabel("6-digit code")

                    if let message = viewModel.message {
                        Label(message, systemImage: "exclamationmark.circle")
                            .font(.subheadline)
                            .foregroundStyle(.red)
                            .fixedSize(horizontal: false, vertical: true)
                    }

                    Button {
                        Task { await viewModel.submit() }
                    } label: {
                        Text("Continue")
                    }
                    .buttonStyle(.brandPrimary)
                    .brandLoading(viewModel.isVerifying)
                    .disabled(!viewModel.canSubmit)

                    Button("Use a different account") {
                        Task { await viewModel.useDifferentAccount() }
                    }
                    .font(.subheadline)
                    .frame(maxWidth: .infinity)
                    .minHitTarget()
                    .disabled(viewModel.isSigningOut || viewModel.isVerifying)
                }
                .padding()
            }
            .scrollDismissesKeyboard(.interactively)
            .navigationBarTitleDisplayMode(.inline)
        }
        .task {
            isCodeFocused = true
            await viewModel.prepare()
        }
        .onChange(of: viewModel.message) { _, message in
            guard let message else { return }
            UINotificationFeedbackGenerator().notificationOccurred(.error)
            UIAccessibility.post(notification: .announcement, argument: message)
        }
    }
}

#Preview {
    TwoStepView()
}

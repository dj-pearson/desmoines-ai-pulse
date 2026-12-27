import SwiftUI

/// The age, terms and email answers Apple does not pass along, asked once
/// after the first sign-in. Nothing is recorded that was not answered here.
struct FinishSetupView: View {
    @State private var service = FinishSetupService.shared
    @State private var auth = AuthService.shared
    @State private var atLeast13 = false
    @State private var acceptedTerms = false
    @State private var emailOptIn = false
    @State private var triedToSubmit = false
    @State private var isSaving = false
    @State private var isSigningOut = false
    @State private var showSaveError = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    Text("Finish setting up")
                        .font(.title2.bold())
                        .accessibilityAddTraits(.isHeader)
                    Text("Google and Apple don't pass these along, so we ask once.")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)

                    TermsAgreementFields(
                        atLeast13: $atLeast13,
                        acceptedTerms: $acceptedTerms,
                        ageError: triedToSubmit && !atLeast13
                            ? "You need to be 13 or older to use Des Moines Insider." : nil,
                        termsError: triedToSubmit && !acceptedTerms ? AuthViewModel.termsMessage : nil
                    )

                    Toggle("Email me weekly Des Moines picks", isOn: $emailOptIn)
                        .font(.subheadline)
                        .tint(Color.accentColor)
                        .frame(minHeight: 44)

                    Button {
                        Task { await submit() }
                    } label: {
                        Text("Continue")
                    }
                    .buttonStyle(.brandPrimary)
                    .brandLoading(isSaving)

                    Button("No thanks, sign me out") {
                        Task {
                            isSigningOut = true
                            try? await auth.signOut(reason: .declinedTerms)
                            isSigningOut = false
                        }
                    }
                    .font(.subheadline)
                    .frame(maxWidth: .infinity)
                    .minHitTarget()
                    .disabled(isSaving || isSigningOut)
                }
                .padding()
            }
            .navigationBarTitleDisplayMode(.inline)
        }
        .alert("Couldn't Save Your Answers", isPresented: $showSaveError) {
            Button("Try Again") { Task { await submit() } }
            Button("Finish Later", role: .cancel) { service.postpone() }
        } message: {
            Text("Check your connection. If you finish later, we'll ask again the next time you open the app.")
        }
    }

    private func submit() async {
        triedToSubmit = true
        guard atLeast13, acceptedTerms else {
            UINotificationFeedbackGenerator().notificationOccurred(.error)
            return
        }
        guard !isSaving else { return }
        isSaving = true
        defer { isSaving = false }
        do {
            try await service.submit(emailOptIn: emailOptIn)
        } catch {
            AppLogger.auth.warning("Finish setup failed: \(error.localizedDescription)")
            showSaveError = true
        }
    }
}

#Preview {
    FinishSetupView()
}

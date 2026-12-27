import SwiftUI

/// GDPR consent screen shown during onboarding for EU users.
/// Explains what data is collected and why, with opt-in toggles.
struct ConsentView: View {
    @State private var consent = ConsentService.shared
    // Privacy-first defaults (IOS-AUDIT-UX-010): non-essential data is opt-in.
    @State private var locationEnabled = false
    @State private var emailEnabled = false
    @State private var analyticsEnabled = false

    let onComplete: () -> Void

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    // Header
                    VStack(alignment: .leading, spacing: 8) {
                        Image(systemName: "hand.raised.fill")
                            .font(.largeTitle)
                            .foregroundStyle(Color.accentColor)
                            .accessibilityHidden(true)

                        Text("Your Privacy Matters")
                            .font(.title2.bold())

                        Text("We need your consent to collect certain data to provide the best experience. You can change these settings anytime in Settings > Privacy.")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                    .padding(.top)

                    // Consent toggles
                    VStack(spacing: 16) {
                        consentToggle(
                            icon: "location.fill",
                            title: "Location",
                            description: "Your approximate location is sent to our assistant when you ask it something, and with Surprise Me picks, so they can suggest places near you. It is not used for advertising.",
                            isOn: $locationEnabled
                        )

                        consentToggle(
                            icon: "envelope.fill",
                            title: "Email",
                            description: "Receive event reminders and weekly digest. You can unsubscribe anytime.",
                            isOn: $emailEnabled
                        )

                        consentToggle(
                            icon: "chart.bar.fill",
                            title: "Analytics",
                            description: "Help us improve the app with anonymous usage data. No personal information is collected.",
                            isOn: $analyticsEnabled
                        )
                    }

                    // Buttons
                    VStack(spacing: 12) {
                        Button {
                            consent.locationConsent = locationEnabled
                            consent.emailConsent = emailEnabled
                            consent.analyticsConsent = analyticsEnabled
                            consent.saveAndComplete()
                            onComplete()
                        } label: {
                            Text("Save Preferences")
                                .font(.headline)
                                .frame(maxWidth: .infinity, minHeight: 44)
                                .padding(.vertical, 4)
                                .background(Color.accentColor)
                                .foregroundStyle(.white)
                                .clipShape(RoundedRectangle(cornerRadius: 12))
                        }
                        .accessibilityLabel("Save your selected privacy preferences")

                        // Decline and Accept are equally prominent (IOS-AUDIT-UX-010):
                        // declining persists a minimal-consent state and dismisses.
                        HStack(spacing: 12) {
                            Button {
                                // ConsentService.revokeAll() rather than three
                                // inline assignments: it does exactly this and is
                                // the only version with tests, but until now its
                                // only callers were those tests. Two copies of
                                // "clear every consent" meant a fourth consent
                                // type would have to be remembered in both places,
                                // and the test suite would keep passing while the
                                // Decline button quietly missed it.
                                //
                                // revokeAll deliberately leaves hasCompletedConsent
                                // alone so revoking in Settings does not re-prompt
                                // (ConsentServiceTests:84); saveAndComplete below
                                // sets it, which is what the inline version did.
                                consent.revokeAll()
                                consent.saveAndComplete()
                                onComplete()
                            } label: {
                                Text("Decline All")
                                    .font(.subheadline.weight(.semibold))
                                    .frame(maxWidth: .infinity, minHeight: 44)
                                    .foregroundStyle(Color.accentColor)
                                    .overlay(
                                        RoundedRectangle(cornerRadius: 12)
                                            .strokeBorder(Color.accentColor.opacity(0.4), lineWidth: 1)
                                    )
                            }
                            .accessibilityLabel("Decline all non-essential data collection")

                            Button {
                                consent.acceptAll()
                                onComplete()
                            } label: {
                                Text("Accept All")
                                    .font(.subheadline.weight(.semibold))
                                    .frame(maxWidth: .infinity, minHeight: 44)
                                    .foregroundStyle(Color.accentColor)
                                    .overlay(
                                        RoundedRectangle(cornerRadius: 12)
                                            .strokeBorder(Color.accentColor.opacity(0.4), lineWidth: 1)
                                    )
                            }
                            .accessibilityLabel("Accept all data collection")
                        }
                    }
                    .padding(.top, 8)
                }
                .padding(.horizontal)
            }
            .navigationTitle("Data Privacy")
            .navigationBarTitleDisplayMode(.inline)
        }
    }

    private func consentToggle(
        icon: String,
        title: String,
        description: String,
        isOn: Binding<Bool>
    ) -> some View {
        HStack(alignment: .top, spacing: 14) {
            Image(systemName: icon)
                .font(.title3)
                .foregroundStyle(Color.accentColor)
                .frame(width: 28)
                .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: 4) {
                Text(title)
                    .font(.subheadline.weight(.semibold))
                Text(description)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            Spacer()

            Toggle("", isOn: isOn)
                .labelsHidden()
                .accessibilityLabel("\(title) data collection")
        }
        .padding()
        .background(Color(.systemGray6), in: RoundedRectangle(cornerRadius: 12))
    }
}

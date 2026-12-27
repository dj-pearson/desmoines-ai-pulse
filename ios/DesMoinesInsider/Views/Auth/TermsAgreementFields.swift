import SwiftUI

/// The two answers an account needs, with links to what is being agreed to.
/// Shared by sign-up and Finish Setting Up. Needs a NavigationStack around it.
struct TermsAgreementFields: View {
    @Binding var atLeast13: Bool
    @Binding var acceptedTerms: Bool
    var ageError: String?
    var termsError: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            field("I'm 13 or older", isOn: $atLeast13, error: ageError)
            field(
                "I agree to the Terms of Service, Privacy Policy and Acceptable Use Policy",
                isOn: $acceptedTerms,
                error: termsError
            )
            VStack(alignment: .leading, spacing: 0) {
                link("Read the Terms of Service", title: "Terms of Service", path: "terms")
                link("Read the Privacy Policy", title: "Privacy Policy", path: "privacy-policy")
                link("Read the Acceptable Use Policy", title: "Acceptable Use", path: "acceptable-use")
            }
        }
    }

    private func field(_ label: String, isOn: Binding<Bool>, error: String?) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Toggle(label, isOn: isOn)
                .font(.subheadline)
                .tint(Color.accentColor)
                .frame(minHeight: 44)
                .accessibilityHint(error ?? "Required")
            if let error {
                Label(error, systemImage: "exclamationmark.circle")
                    .font(.caption)
                    .foregroundStyle(.red)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private func link(_ label: String, title: String, path: String) -> some View {
        NavigationLink {
            WebViewPage(title: title, url: Config.siteURL.appendingPathComponent(path))
        } label: {
            Text(label)
                .font(.subheadline)
                .foregroundStyle(Color.accentColor)
                .minHitTarget()
        }
    }
}

/// The five password rules, each marked as met or not while typing.
struct PasswordRuleChecklist: View {
    let password: String

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(PasswordRule.allCases) { rule in
                let isMet = rule.isMet(by: password)
                HStack(spacing: 8) {
                    Image(systemName: isMet ? "checkmark.circle.fill" : "circle")
                        .foregroundStyle(isMet ? Color.green : Color.secondary)
                    Text(rule.label)
                        .foregroundStyle(isMet ? .primary : .secondary)
                }
                .font(.caption)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("\(rule.label), \(isMet ? "met" : "not met")")
            }
            if password.utf16.count > PasswordRule.maximumLength,
               let problem = PasswordRule.problem(with: password) {
                Text(problem)
                    .font(.caption)
                    .foregroundStyle(.red)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

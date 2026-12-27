import SwiftUI

/// Settings > Account Security.
struct AccountSecurityView: View {
    @State private var viewModel = AccountSecurityViewModel()
    @State private var biometric = BiometricAuthService.shared
    @State private var showSignOutConfirmation = false
    @State private var showNewPassword = false

    var body: some View {
        List {
            signInSection
            passwordSection
            twoStepSection
            // Shown when enabled even if biometrics went away (e.g. Face ID
            // was reset), so the user can still turn it off
            // (IOS-DD-ACCOUNT-05).
            if biometric.isAvailable || biometric.isEnabled {
                biometricSection
            }
            otherDevicesSection
        }
        .scrollDismissesKeyboard(.interactively)
        .navigationTitle("Account Security")
        .navigationBarTitleDisplayMode(.inline)
        .confirmationDialog(
            "Sign out other devices?",
            isPresented: $showSignOutConfirmation,
            titleVisibility: .visible
        ) {
            Button("Sign Out Other Devices", role: .destructive) {
                Task { await viewModel.signOutOthers() }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Every other phone, tablet and browser signed in to this account will need the password again.")
        }
        .alert(item: $viewModel.notice) { notice in
            Alert(title: Text(notice.title), message: Text(notice.message), dismissButton: .default(Text("OK")))
        }
    }

    // MARK: - Sections

    private var signInSection: some View {
        Section("How You Sign In") {
            if let email = viewModel.email {
                LabeledContent("Email", value: email)
            }
            LabeledContent(
                "Method",
                value: viewModel.signInMethods.isEmpty
                    ? "Unavailable"
                    : viewModel.signInMethods.joined(separator: ", ")
            )
        }
    }

    @ViewBuilder
    private var passwordSection: some View {
        if !viewModel.hasPassword {
            Section {
                Button {
                    Task { await viewModel.sendSetPasswordEmail() }
                } label: {
                    workingLabel("Set a Password", icon: "key", isWorking: viewModel.isWorking)
                }
                .disabled(viewModel.isWorking || viewModel.email == nil)
            } header: {
                Text("Password")
            } footer: {
                Text("This account has no password. We'll email you a link to choose one, and you can keep signing in the way you do now.")
            }
        } else if viewModel.step == .idle {
            Section {
                Button {
                    Task { await viewModel.sendCode() }
                } label: {
                    workingLabel("Change Password", icon: "key", isWorking: viewModel.isWorking)
                }
                .disabled(viewModel.isWorking)
                passwordMessage
            } header: {
                Text("Password")
            } footer: {
                Text("We'll email you a code first, to make sure it's you.")
            }
        } else {
            changePasswordForm
        }
    }

    private var changePasswordForm: some View {
        Section {
            TextField("Code from the email", text: $viewModel.code)
                .textContentType(.oneTimeCode)
                .keyboardType(.numberPad)
                .accessibilityLabel("Code from the email")
            Group {
                if showNewPassword {
                    TextField("New password", text: $viewModel.newPassword)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                } else {
                    SecureField("New password", text: $viewModel.newPassword)
                }
            }
            .textContentType(.newPassword)
            .accessibilityLabel("New password")
            Toggle("Show password", isOn: $showNewPassword)
            PasswordRuleChecklist(password: viewModel.newPassword)
            passwordMessage
            Button {
                Task { await viewModel.savePassword() }
            } label: {
                workingLabel("Save New Password", icon: "checkmark", isWorking: viewModel.isWorking)
            }
            .disabled(!viewModel.canSavePassword)
            Button("Send a New Code") { Task { await viewModel.sendCode() } }
                .disabled(viewModel.isWorking)
            Button("Cancel", role: .cancel) { viewModel.cancelPasswordChange() }
                .disabled(viewModel.isWorking)
        } header: {
            Text("Change Password")
        } footer: {
            Text("We sent a code to \(viewModel.email ?? "your email"). Saving signs out your other devices.")
        }
    }

    @ViewBuilder
    private var passwordMessage: some View {
        if let message = viewModel.passwordMessage {
            Label(message, systemImage: "exclamationmark.circle")
                .font(.subheadline)
                .foregroundStyle(.red)
                .accessibilityLabel("Error: \(message)")
        }
    }

    private var twoStepSection: some View {
        Section {
            LabeledContent("Two-Step Sign-In", value: viewModel.hasTwoStep ? "On" : "Off")
        } footer: {
            Text(viewModel.hasTwoStep
                ? "Signing in asks for a code from your authenticator app. Manage it on the website, under Profile."
                : "Add a code from an authenticator app to your sign-in. Turn it on from the website, under Profile.")
        }
    }

    private var biometricSection: some View {
        Section {
            Toggle(isOn: Binding(
                get: { biometric.isEnabled },
                set: { newValue in
                    Task {
                        if newValue {
                            _ = await biometric.enable()
                        } else {
                            biometric.disable()
                        }
                    }
                }
            )) {
                Label(biometric.biometricName, systemImage: biometric.biometricIcon)
            }
            .accessibilityLabel("Unlock with \(biometric.biometricName)")
        } footer: {
            Text("Locks this app when you leave it. It doesn't replace your password.")
        }
    }

    private var otherDevicesSection: some View {
        Section {
            Button(role: .destructive) {
                showSignOutConfirmation = true
            } label: {
                workingLabel(
                    "Sign Out Other Devices",
                    icon: "iphone.slash",
                    isWorking: viewModel.isSigningOutOthers
                )
            }
            .disabled(viewModel.isSigningOutOthers)
        } footer: {
            Text("Use this if you lost a device or signed in somewhere shared. This one stays signed in.")
        }
    }

    private func workingLabel(_ title: String, icon: String, isWorking: Bool) -> some View {
        Label {
            Text(title)
        } icon: {
            if isWorking {
                ProgressView()
            } else {
                Image(systemName: icon)
            }
        }
    }
}

#Preview {
    NavigationStack { AccountSecurityView() }
}

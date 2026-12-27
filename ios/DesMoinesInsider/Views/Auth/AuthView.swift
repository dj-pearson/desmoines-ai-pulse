import SwiftUI
import AuthenticationServices

/// Authentication view with sign in, sign up tabs, Apple and Google.
struct AuthView: View {
    /// True when presented in a sheet (MainTabView), which has no back button,
    /// so the view adds its own Cancel (IOS-DD-ACCOUNT-15).
    var isModal = false
    /// Why it was opened, when a failed email link sent the user here.
    var entry: SignInEntry?

    @State private var viewModel = AuthViewModel()
    @State private var didApplyEntry = false
    @State private var isSignUpMode = false
    @State private var showPassword = false
    @State private var showConfirmPassword = false
    @FocusState private var emailFocused: Bool
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.openURL) private var openURL

    var body: some View {
        ScrollView {
            VStack(spacing: 24) {
                // Logo / Header
                VStack(spacing: 10) {
                    Image("AppLogo")
                        .resizable()
                        .scaledToFit()
                        .frame(width: 180)

                    Text(isSignUpMode ? "Create your account" : "Welcome back")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
                .padding(.top, 20)

                // Toggle
                Picker("Authentication mode", selection: $isSignUpMode) {
                    Text("Sign In").tag(false)
                    Text("Sign Up").tag(true)
                }
                .pickerStyle(.segmented)
                .padding(.horizontal)
                .accessibilityLabel("Choose sign in or sign up")

                if let pending = viewModel.pendingVerificationEmail {
                    checkInboxPanel(email: pending)
                        .padding(.horizontal)
                }

                // Form
                VStack(spacing: 14) {
                    if isSignUpMode {
                        HStack(spacing: 12) {
                            TextField("First Name", text: $viewModel.firstName)
                                .textContentType(.givenName)
                                .submitLabel(.next)
                                .textFieldStyle(.glassInput)
                            TextField("Last Name", text: $viewModel.lastName)
                                .textContentType(.familyName)
                                .submitLabel(.next)
                                .textFieldStyle(.glassInput)
                        }
                    }

                    VStack(alignment: .leading, spacing: 4) {
                        TextField("Email", text: $viewModel.email)
                            .textContentType(.emailAddress)
                            .submitLabel(.next)
                            .keyboardType(.emailAddress)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .textFieldStyle(.glassInput)
                            .focused($emailFocused)

                        if !viewModel.email.isEmpty && !viewModel.isEmailValid {
                            Text("Please enter a valid email address")
                                .font(.caption)
                                .foregroundStyle(.red)
                                .accessibilityLabel("Email validation error: invalid email format")
                        } else if let hint = viewModel.emailFieldHint {
                            Text(hint)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }

                    VStack(alignment: .leading, spacing: 4) {
                        passwordField(
                            title: "Password",
                            text: $viewModel.password,
                            isVisible: $showPassword,
                            contentType: isSignUpMode ? .newPassword : .password,
                            // Sign-in ends here; sign-up still has Confirm below.
                            isFinalField: !isSignUpMode
                        )

                        if isSignUpMode {
                            passwordHelp
                        }
                    }

                    if isSignUpMode {
                        VStack(alignment: .leading, spacing: 4) {
                            passwordField(
                                title: "Confirm Password",
                                text: $viewModel.confirmPassword,
                                isVisible: $showConfirmPassword,
                                contentType: .newPassword,
                                isFinalField: true
                            )

                            if !viewModel.confirmPassword.isEmpty && !viewModel.passwordsMatch {
                                Text("Passwords do not match")
                                    .font(.caption)
                                    .foregroundStyle(.red)
                                    .accessibilityLabel("Password validation error: passwords do not match")
                            }
                        }

                        signUpAnswers
                    }

                    // Lockout warning
                    if viewModel.isLockedOut {
                        HStack(spacing: 6) {
                            Image(systemName: "lock.fill")
                                .foregroundStyle(.red)
                            Text("Too many attempts. Try again in \(viewModel.lockoutSecondsRemaining)s")
                                .font(.caption.weight(.medium))
                                .foregroundStyle(.red)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .accessibilityElement(children: .combine)
                    }
                }
                .padding(.horizontal)

                // Primary action
                Button {
                    submit()
                } label: {
                    Text(isSignUpMode ? "Create Account" : "Sign In")
                }
                .buttonStyle(.brandPrimary)
                // Announces "Loading", dims, and disables while submitting (UX-008).
                .brandLoading(viewModel.isSigningIn || viewModel.isSigningUp)
                .disabled(viewModel.isLockedOut || viewModel.isSigningInWithGoogle)
                .padding(.horizontal)

                // Forgot password
                if !isSignUpMode {
                    forgotPassword
                }

                // Divider
                HStack {
                    Rectangle().fill(Color(.separator)).frame(height: 1)
                    Text("or")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    Rectangle().fill(Color(.separator)).frame(height: 1)
                }
                .padding(.horizontal)

                // Apple Sign-In
                SignInWithAppleButton(.signIn) { request in
                    request.requestedScopes = [.fullName, .email]
                    // Generate nonce and set its SHA-256 hash on the request.
                    // Supabase requires the raw nonce + hashed nonce in id_token to match.
                    let nonce = AuthService.shared.generateNonce()
                    request.nonce = AuthService.sha256(nonce)
                } onCompletion: { result in
                    Task {
                        await viewModel.handleAppleSignIn(result: result)
                        if viewModel.isAuthenticated || viewModel.needsSecondFactor {
                            dismiss()
                        }
                    }
                }
                // Black on a dark background disappeared (IOS-DD-ACCOUNT-15).
                // The button does not restyle in place, so `.id` rebuilds it.
                .signInWithAppleButtonStyle(colorScheme == .dark ? .white : .black)
                .id(colorScheme)
                .frame(height: 50)
                .clipShape(RoundedRectangle(cornerRadius: 12))
                .padding(.horizontal)

                googleButton
                    .padding(.horizontal)
            }
            .padding(.bottom, 40)
        }
        // Let the user dismiss the keyboard by dragging; in sign-up mode the
        // lower fields + Create Account button sit below it (IOS-AUDIT-UX-045).
        .scrollDismissesKeyboard(.interactively)
        .navigationBarTitleDisplayMode(.inline)
        .task {
            // Runs again on the way back from the terms pages; once is enough.
            guard let entry, !didApplyEntry else { return }
            didApplyEntry = true
            viewModel.apply(entry)
        }
        .toolbar {
            if isModal {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
            }
        }
        .alert(isSignUpMode ? "Couldn't Create Account" : "Couldn't Sign In", isPresented: $viewModel.showError) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(viewModel.errorMessage ?? "Something went wrong.")
        }
        .alert("Check Your Email", isPresented: $viewModel.showVerificationAlert) {
            // With an address pending, stay: the inline panel carries Resend
            // and Open Mail. Dismissing used to drop the address entirely.
            Button("OK", role: .cancel) {
                if viewModel.pendingVerificationEmail == nil { dismiss() }
            }
        } message: {
            Text("If that address can be used for a new account, a confirmation link is on its way. Open it on this iPhone to finish signing up.")
        }
        .alert("Email Sent", isPresented: $viewModel.showInfo) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(viewModel.infoMessage ?? "")
        }
    }

    /// The server's refusal, if any, and the rules as they are met.
    @ViewBuilder
    private var passwordHelp: some View {
        if let error = viewModel.passwordError {
            Label(error, systemImage: "exclamationmark.circle")
                .font(.caption)
                .foregroundStyle(.red)
                .fixedSize(horizontal: false, vertical: true)
        }
        PasswordRuleChecklist(password: viewModel.password)
            .padding(.top, 4)
    }

    /// What an account needs besides the address and password.
    @ViewBuilder
    private var signUpAnswers: some View {
        TermsAgreementFields(
            atLeast13: $viewModel.atLeast13,
            acceptedTerms: $viewModel.acceptedTerms,
            ageError: viewModel.ageError,
            termsError: viewModel.termsError
        )

        // Interests are asked in onboarding now; the form only
        // asks for the marketing opt-in (IOS-DD-ACCOUNT-01).
        Toggle("Email me weekly Des Moines picks", isOn: $viewModel.emailOptIn)
            .font(.subheadline)
            .tint(Color.accentColor)
    }

    private var forgotPassword: some View {
        Button {
            Task {
                await viewModel.resetPassword()
                if viewModel.emailFieldHint != nil {
                    emailFocused = true
                }
            }
        } label: {
            Text("Forgot Password?")
                .font(.subheadline)
                .foregroundStyle(Color.accentColor)
                .minHitTarget()
        }
    }

    /// Google's own colors for the mark, on a plain outlined button the size
    /// of Apple's above it.
    private var googleButton: some View {
        Button {
            Task {
                await viewModel.signInWithGoogle()
                if viewModel.isAuthenticated || viewModel.needsSecondFactor {
                    dismiss()
                }
            }
        } label: {
            HStack(spacing: 8) {
                if viewModel.isSigningInWithGoogle {
                    ProgressView()
                } else {
                    Image("GoogleLogo")
                        .resizable()
                        .scaledToFit()
                        .frame(width: 20, height: 20)
                        .accessibilityHidden(true)
                }
                Text(viewModel.isSigningInWithGoogle ? "Signing in with Google" : "Sign in with Google")
                    .font(.body.weight(.medium))
                    .foregroundStyle(Color.primary)
            }
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, minHeight: 50)
            .background(Color(.systemBackground), in: RoundedRectangle(cornerRadius: 12))
            .overlay {
                RoundedRectangle(cornerRadius: 12)
                    .strokeBorder(Color(.secondaryLabel), lineWidth: 1)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(viewModel.isSigningInWithGoogle || viewModel.isSigningIn || viewModel.isSigningUp)
    }

    // MARK: - Password field with show/hide toggle (IOS-AUDIT-UX-008)

    /// The form's primary action, shared by the button and by the keyboard's
    /// submit key (IOS-AUDIT-UX-045 AC3).
    ///
    /// Extracted rather than duplicated: a `.go` submit label that does nothing
    /// when pressed is worse than no label at all, because the keyboard now
    /// advertises an action the form does not perform. Both paths run the same
    /// code, so they cannot drift.
    private func submit() {
        Task {
            if isSignUpMode {
                await viewModel.signUp()
            } else {
                await viewModel.signIn()
            }
            if viewModel.isAuthenticated || viewModel.needsSecondFactor {
                dismiss()
            }
        }
    }

    @ViewBuilder
    private func passwordField(
        title: String,
        text: Binding<String>,
        isVisible: Binding<Bool>,
        contentType: UITextContentType,
        isFinalField: Bool
    ) -> some View {
        Group {
            if isVisible.wrappedValue {
                TextField(title, text: text)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
            } else {
                SecureField(title, text: text)
            }
        }
        .textContentType(contentType)
        // The last field a user fills submits; earlier ones advance. In sign-up
        // the confirm field follows the password, so only confirm is final.
        //
        // A Bool rather than passing a SubmitLabel and comparing it: SwiftUI's
        // SubmitLabel is not Equatable, so `submitLabel == .go` does not compile.
        .submitLabel(isFinalField ? .go : .next)
        .onSubmit { if isFinalField { submit() } }
        .textFieldStyle(.glassInput)
        // Persistent label independent of the placeholder.
        .accessibilityLabel(title)
        .overlay(alignment: .trailing) {
            Button {
                isVisible.wrappedValue.toggle()
            } label: {
                Image(systemName: isVisible.wrappedValue ? "eye.slash.fill" : "eye.fill")
                    .foregroundStyle(.secondary)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
            }
            .padding(.trailing, 4)
            .accessibilityLabel(isVisible.wrappedValue ? "Hide \(title.lowercased())" : "Show \(title.lowercased())")
        }
    }

    // MARK: - Check your inbox (IOS-DD-ACCOUNT-06)

    private func checkInboxPanel(email: String) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Label("Check your inbox", systemImage: "envelope.badge")
                .font(.headline)
            Text("Confirm \(email) with the link we sent, then sign in.")
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)

            ViewThatFits(in: .horizontal) {
                HStack(spacing: 12) { checkInboxButtons }
                VStack(alignment: .leading, spacing: 8) { checkInboxButtons }
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 12))
        .accessibilityElement(children: .contain)
    }

    @ViewBuilder
    private var checkInboxButtons: some View {
        Button {
            Task { await viewModel.resendVerification() }
        } label: {
            Text(viewModel.resendCooldownRemaining > 0
                 ? "Resend in \(viewModel.resendCooldownRemaining)s"
                 : "Resend link")
                .font(.subheadline.weight(.semibold))
        }
        .disabled(viewModel.resendCooldownRemaining > 0 || viewModel.isResending)
        .minHitTarget()

        Button {
            if let url = URL(string: "message://") { openURL(url) }
        } label: {
            Text("Open Mail").font(.subheadline.weight(.semibold))
        }
        .minHitTarget()

        Button {
            viewModel.clearPendingVerification()
            emailFocused = true
        } label: {
            Text("Use a different email").font(.subheadline)
        }
        .minHitTarget()
    }
}

// MARK: - Rounded Input TextField Style

struct RoundedInputStyle: TextFieldStyle {
    func _body(configuration: TextField<Self._Label>) -> some View {
        configuration
            .padding(.horizontal, 14)
            .padding(.vertical, 12)
            .background(Color(.systemGray6), in: RoundedRectangle(cornerRadius: 10))
    }
}

extension TextFieldStyle where Self == RoundedInputStyle {
    static var roundedInput: RoundedInputStyle { RoundedInputStyle() }
}

#Preview {
    NavigationStack {
        AuthView()
    }
}

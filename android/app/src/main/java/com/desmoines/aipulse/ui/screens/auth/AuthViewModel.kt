package com.desmoines.aipulse.ui.screens.auth

import com.desmoines.aipulse.util.AppLogger
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.desmoines.aipulse.data.model.UserProfile
import com.desmoines.aipulse.data.remote.BillingService
import com.desmoines.aipulse.data.remote.SignUpOutcome
import com.desmoines.aipulse.data.remote.SignUpRequest
import com.desmoines.aipulse.data.repository.AuthRepository
import com.desmoines.aipulse.util.AuthAction
import com.desmoines.aipulse.util.AuthErrorMapper
import com.desmoines.aipulse.util.Config
import com.desmoines.aipulse.util.InterestCatalog
import com.desmoines.aipulse.util.PasswordRules
import com.desmoines.aipulse.util.SecondFactorGate
import com.desmoines.aipulse.util.SessionTimeoutService
import dagger.hilt.android.lifecycle.HiltViewModel
import io.github.jan.supabase.auth.SignOutScope
import io.github.jan.supabase.auth.status.SessionStatus
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import javax.inject.Inject

/**
 * ViewModel for authentication flows (sign in, sign up, profile management).
 * Mirrors iOS AuthViewModel.swift with identical validation, rate limiting, and state management.
 */
@HiltViewModel
class AuthViewModel @Inject constructor(
    private val authRepository: AuthRepository,
    private val billingService: BillingService,
    private val sessionTimeoutService: SessionTimeoutService,
    private val secondFactorGate: SecondFactorGate,
) : ViewModel() {

    // MARK: - Auth State

    private val _currentProfile = MutableStateFlow<UserProfile?>(null)
    val currentProfile: StateFlow<UserProfile?> = _currentProfile.asStateFlow()

    private val _isAuthenticated = MutableStateFlow(false)
    val isAuthenticated: StateFlow<Boolean> = _isAuthenticated.asStateFlow()

    private val _isAdmin = MutableStateFlow(false)
    val isAdmin: StateFlow<Boolean> = _isAdmin.asStateFlow()

    private val _isLoading = MutableStateFlow(true)
    val isLoading: StateFlow<Boolean> = _isLoading.asStateFlow()

    // MARK: - Form State

    private val _isSigningIn = MutableStateFlow(false)
    val isSigningIn: StateFlow<Boolean> = _isSigningIn.asStateFlow()

    private val _isSigningUp = MutableStateFlow(false)
    val isSigningUp: StateFlow<Boolean> = _isSigningUp.asStateFlow()

    private val _errorMessage = MutableStateFlow<String?>(null)
    val errorMessage: StateFlow<String?> = _errorMessage.asStateFlow()

    /**
     * The address a confirmation link went to, while sign-up waits on it.
     * Non-null means the account exists but has no session yet.
     */
    private val _pendingConfirmationEmail = MutableStateFlow<String?>(null)
    val pendingConfirmationEmail: StateFlow<String?> = _pendingConfirmationEmail.asStateFlow()

    /** Seconds until another confirmation email can be asked for. */
    private val _resendSecondsRemaining = MutableStateFlow(0)
    val resendSecondsRemaining: StateFlow<Int> = _resendSecondsRemaining.asStateFlow()
    private var resendJob: Job? = null

    /** Said under the resend button once another link has gone out. */
    private val _resendNotice = MutableStateFlow<String?>(null)
    val resendNotice: StateFlow<String?> = _resendNotice.asStateFlow()

    /** The address a reset was asked for. Stays up until the form changes. */
    private val _resetRequestedFor = MutableStateFlow<String?>(null)
    val resetRequestedFor: StateFlow<String?> = _resetRequestedFor.asStateFlow()

    /** Sign-up was tried with a required box unticked. */
    private val _showConsentErrors = MutableStateFlow(false)
    val showConsentErrors: StateFlow<Boolean> = _showConsentErrors.asStateFlow()

    // Held here rather than in saved instance state, which Android writes to
    // disk. Both are dropped as soon as they have been used.
    private val _password = MutableStateFlow("")
    val password: StateFlow<String> = _password.asStateFlow()

    private val _confirmPassword = MutableStateFlow("")
    val confirmPassword: StateFlow<String> = _confirmPassword.asStateFlow()

    fun setPassword(value: String) {
        _password.value = value
        onFormChanged()
    }

    fun setConfirmPassword(value: String) {
        _confirmPassword.value = value
        onFormChanged()
    }

    private fun clearPasswords() {
        _password.value = ""
        _confirmPassword.value = ""
    }

    /** Any edit retires what the last attempt said. */
    fun onFormChanged() {
        _errorMessage.value = null
        _recoveryAction.value = null
        _resetRequestedFor.value = null
        if (!isLockedOut) _lockoutNotice.value = null
    }

    private val _recoveryAction = MutableStateFlow<AuthErrorMapper.RecoveryAction?>(null)
    val recoveryAction: StateFlow<AuthErrorMapper.RecoveryAction?> = _recoveryAction.asStateFlow()

    // MARK: - Rate Limiting

    private val _lockoutSecondsRemaining = MutableStateFlow(0)
    val lockoutSecondsRemaining: StateFlow<Int> = _lockoutSecondsRemaining.asStateFlow()

    /**
     * What a screen reader is told about the lockout: one sentence when it
     * starts and one when it ends. The seconds are kept out of it, or TalkBack
     * reads the row again every second.
     */
    private val _lockoutNotice = MutableStateFlow<String?>(null)
    val lockoutNotice: StateFlow<String?> = _lockoutNotice.asStateFlow()

    private val failedAttemptTimestamps = mutableListOf<Long>()
    private var lockoutJob: Job? = null

    val isLockedOut: Boolean get() = _lockoutSecondsRemaining.value > 0

    init {
        startAuthListener()
    }

    // MARK: - Auth State Listener

    private fun startAuthListener() {
        val sessionFlow = authRepository.sessionStatus ?: run {
            _isLoading.value = false
            return
        }

        viewModelScope.launch {
            sessionFlow.collect { status ->
                when (status) {
                    is SessionStatus.Authenticated -> {
                        if (secondFactorGate.isOwed(status.session)) {
                            // MainActivity asks for the code. Until it is in,
                            // this isn't a sign-in: no profile, admin check or
                            // billing read. The aal2 session that follows
                            // arrives here as its own status.
                            _isAuthenticated.value = false
                            _isLoading.value = false
                            return@collect
                        }
                        val userId = status.session.user?.id
                        _isAuthenticated.value = true
                        if (userId != null) {
                            fetchProfileAndCheckAdmin(userId)
                        }
                        // Re-resolve the backend tier so a fresh sign-in (or
                        // a sign-in to a different account in the same
                        // session) immediately reflects the new account's
                        // entitlements.
                        billingService.refreshBackendTier()
                        _isLoading.value = false
                    }
                    is SessionStatus.NotAuthenticated -> {
                        _currentProfile.value = null
                        _isAuthenticated.value = false
                        _isAdmin.value = false
                        // Idempotent; SignOutCleaner also calls it, but not
                        // every way a session ends goes through sign-out.
                        sessionTimeoutService.stopTracking()
                        // Drop the cached backend tier so the next account
                        // never briefly inherits the previous account's
                        // entitlement.
                        billingService.clearBackendTier()
                        _isLoading.value = false
                    }
                    is SessionStatus.Initializing -> {
                        // Still loading
                    }
                    else -> {
                        _isLoading.value = false
                    }
                }
            }
        }
    }

    private suspend fun fetchProfileAndCheckAdmin(userId: String) {
        authRepository.fetchProfile(userId)
            .onSuccess { profile -> _currentProfile.value = profile }
            .onFailure {
                // Keep the last profile through a failed refresh, but never
                // another account's.
                if (_currentProfile.value?.userId != userId) _currentProfile.value = null
            }
        authRepository.checkAdminRole(userId).onSuccess { isAdmin ->
            _isAdmin.value = isAdmin
            if (isAdmin) startOrExpireAdminSession()
        }
    }

    /**
     * Begins admin session-timeout tracking, or ends the session outright if it
     * had already expired while the app was closed.
     *
     * Order matters: startTracking() resets the idle timer, so the persisted
     * timestamps have to be judged first or a session that timed out overnight
     * would be silently renewed on next launch.
     *
     * Only admins are tracked; see SessionTimeoutService for why.
     */
    private suspend fun startOrExpireAdminSession() {
        if (!sessionTimeoutService.isSessionValid()) {
            AppLogger.auth.info("Admin session already expired while the app was closed; signing out")
            authRepository.signOut(SignOutScope.LOCAL)
            return
        }
        sessionTimeoutService.startTracking()
    }

    // MARK: - Validation

    fun isEmailValid(email: String): Boolean {
        if (email.isEmpty()) return true // don't show error on empty
        val pattern = "^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}$"
        return email.matches(Regex(pattern))
    }

    // MARK: - Sign In

    fun signIn(email: String, password: String) {
        val address = email.trim()
        if (address.isEmpty() || password.isEmpty()) {
            setError("Please enter your email and password.")
            return
        }
        if (!isEmailValid(address)) {
            setError("Please enter a valid email address.")
            return
        }
        if (isLockedOut) {
            setError("Too many attempts. Try again in ${_lockoutSecondsRemaining.value} seconds.")
            return
        }

        _isSigningIn.value = true
        _errorMessage.value = null

        viewModelScope.launch {
            authRepository.signIn(address, password)
                .onSuccess {
                    failedAttemptTimestamps.clear()
                    _recoveryAction.value = null
                    clearPasswords()
                }
                .onFailure { error ->
                    // Only a wrong password is an attempt at guessing one. A
                    // dead connection used to count too, and five of those
                    // told an offline person "Too many attempts".
                    if (AuthErrorMapper.isInvalidCredentials(error)) recordFailedAttempt()
                    if (AuthErrorMapper.isEmailNotConfirmed(error)) {
                        _pendingConfirmationEmail.value = address
                    } else {
                        show(error, AuthAction.SIGN_IN)
                    }
                }
            _isSigningIn.value = false
        }
    }

    // MARK: - Sign Up

    fun signUp(form: SignUpForm) {
        val address = form.email.trim()
        val problem = when {
            address.isEmpty() -> "Please enter your email address."
            !isEmailValid(address) -> "Please enter a valid email address."
            else -> PasswordRules.problem(form.password, form.confirmPassword)
        }
        // Both checks run, so one tap shows everything that needs fixing.
        val consentGiven = form.isAtLeast13 && form.acceptsTerms
        _showConsentErrors.value = !consentGiven
        if (problem != null) {
            setError(problem)
            return
        }
        if (!consentGiven) return

        _isSigningUp.value = true
        _errorMessage.value = null

        viewModelScope.launch {
            authRepository.signUp(
                SignUpRequest(
                    email = address,
                    password = form.password,
                    firstName = form.firstName.trim().ifEmpty { null },
                    lastName = form.lastName.trim().ifEmpty { null },
                    interests = InterestCatalog.normalize(form.interests.toList()).ifEmpty { null },
                    marketingEmail = form.marketingEmail,
                )
            )
                .onSuccess { outcome ->
                    _recoveryAction.value = null
                    clearPasswords()
                    when (outcome) {
                        // The session listener sees the new session and the
                        // screen navigates away; nothing to show here.
                        SignUpOutcome.SignedIn -> _pendingConfirmationEmail.value = null
                        is SignUpOutcome.ConfirmationRequired -> {
                            _pendingConfirmationEmail.value = outcome.email
                            // A link just went out, and the server refuses
                            // another within the minute.
                            startResendCooldown()
                        }
                    }
                }
                .onFailure { error -> show(error, AuthAction.SIGN_UP) }
            _isSigningUp.value = false
        }
    }

    // MARK: - Google Sign-In

    fun signInWithGoogle(idToken: String) {
        viewModelScope.launch {
            _isSigningIn.value = true
            authRepository.signInWithGoogle(idToken)
                .onFailure { error -> show(error, AuthAction.GOOGLE_SIGN_IN) }
            _isSigningIn.value = false
        }
    }

    /**
     * Credential Manager failed before there was an id token to send. Routed
     * through the same error state as every other auth failure so the button
     * never fails silently.
     */
    fun onGoogleSignInFailed(message: String) {
        setError(message)
    }

    // MARK: - Apple Sign-In (XPLAT-012)

    /**
     * Hand off to the browser. No spinner is left running: the user is in
     * another app until the redirect returns, and a cancelled sheet never
     * returns at all, so a flag set here would have nothing to clear it. The
     * outcome arrives as an auth-callback notice on MainScreen.
     */
    fun signInWithApple() {
        viewModelScope.launch {
            authRepository.signInWithApple()
                .onFailure { setError(APPLE_SIGN_IN_FAILED_MESSAGE) }
        }
    }

    // MARK: - Reset Password

    fun resetPassword(email: String) {
        val address = email.trim()
        if (address.isEmpty() || !isEmailValid(address)) {
            setError("Enter your email address above, then tap Forgot password.")
            return
        }

        viewModelScope.launch {
            authRepository.resetPassword(address)
                .onSuccess {
                    onFormChanged()
                    _resetRequestedFor.value = address
                }
                .onFailure { error -> show(error, AuthAction.RESET_PASSWORD) }
        }
    }

    // MARK: - Resend Verification

    fun resendVerification(email: String) {
        val address = email.trim()
        if (address.isEmpty() || _resendSecondsRemaining.value > 0) return
        _errorMessage.value = null
        _resendNotice.value = null
        startResendCooldown()
        viewModelScope.launch {
            authRepository.resendSignUpConfirmation(address)
                .onSuccess { _resendNotice.value = "We sent another link to $address." }
                .onFailure { error ->
                    show(error, AuthAction.RESEND_CONFIRMATION)
                    // Nothing was sent, so there is nothing to wait for unless
                    // the server said to wait.
                    if (_recoveryAction.value != AuthErrorMapper.RecoveryAction.WAIT_AND_RETRY) {
                        resendJob?.cancel()
                        _resendSecondsRemaining.value = 0
                    }
                }
        }
    }

    private fun startResendCooldown() {
        resendJob?.cancel()
        _resendSecondsRemaining.value = RESEND_COOLDOWN_SECONDS
        resendJob = viewModelScope.launch {
            while (_resendSecondsRemaining.value > 0) {
                delay(1000)
                _resendSecondsRemaining.value -= 1
            }
        }
    }

    // MARK: - Helpers

    fun clearError() {
        _errorMessage.value = null
    }

    /** Leave the check-your-email state, back to the sign-in form. */
    fun dismissConfirmationPending() {
        _pendingConfirmationEmail.value = null
        _resendNotice.value = null
        onFormChanged()
    }

    private fun setError(message: String) {
        _errorMessage.value = message
        _recoveryAction.value = null
    }

    private fun show(error: Throwable, action: AuthAction) {
        val mapped = AuthErrorMapper.map(error, action)
        _errorMessage.value = mapped.message
        _recoveryAction.value = mapped.recoveryAction
    }

    // MARK: - Rate Limiting

    private fun recordFailedAttempt() {
        val now = System.currentTimeMillis()
        failedAttemptTimestamps.add(now)

        // Remove attempts outside the window
        val windowMs = Config.AUTH_WINDOW_MINUTES * 60 * 1000L
        failedAttemptTimestamps.removeAll { now - it >= windowMs }

        if (failedAttemptTimestamps.size >= Config.MAX_AUTH_ATTEMPTS) {
            startLockout()
        }
    }

    private fun startLockout() {
        _lockoutSecondsRemaining.value = Config.AUTH_LOCKOUT_SECONDS
        _lockoutNotice.value = LOCKOUT_STARTED_MESSAGE
        lockoutJob?.cancel()
        lockoutJob = viewModelScope.launch {
            while (_lockoutSecondsRemaining.value > 0) {
                delay(1000)
                _lockoutSecondsRemaining.value -= 1
            }
            failedAttemptTimestamps.clear()
            _lockoutNotice.value = LOCKOUT_ENDED_MESSAGE
        }
    }

    companion object {
        const val LOCKOUT_STARTED_MESSAGE =
            "Too many attempts. Wait ${Config.AUTH_LOCKOUT_SECONDS} seconds, then try again."
        const val LOCKOUT_ENDED_MESSAGE = "You can try again now."

        /** No browser to open, or no Supabase client in this build. */
        const val APPLE_SIGN_IN_FAILED_MESSAGE =
            "Couldn't open Sign in with Apple. Check that a web browser is installed, then try again."

        const val RESEND_COOLDOWN_SECONDS = 60
    }
}

/** The sign-up form as it stands when the button is tapped. */
data class SignUpForm(
    val email: String,
    val password: String,
    val confirmPassword: String,
    val firstName: String = "",
    val lastName: String = "",
    val interests: Set<String> = emptySet(),
    val isAtLeast13: Boolean = false,
    val acceptsTerms: Boolean = false,
    val marketingEmail: Boolean = false,
) {
    override fun toString(): String = "SignUpForm"
}

package com.desmoines.aipulse.ui.screens.auth

import com.desmoines.aipulse.data.remote.BillingService
import com.desmoines.aipulse.data.remote.SignUpOutcome
import com.desmoines.aipulse.data.repository.AuthRepository
import com.desmoines.aipulse.data.remote.SignUpRequest
import com.desmoines.aipulse.testing.TestSessions
import com.desmoines.aipulse.util.AuthErrorMapper
import com.desmoines.aipulse.util.Config
import com.desmoines.aipulse.util.SecondFactorGate
import com.desmoines.aipulse.util.SessionTimeoutService
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import io.github.jan.supabase.auth.status.SessionSource
import io.github.jan.supabase.auth.status.SessionStatus
import java.io.IOException
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Nested
import org.junit.jupiter.api.Test

@OptIn(ExperimentalCoroutinesApi::class)
class AuthViewModelTest {

    private val testDispatcher = StandardTestDispatcher()
    private lateinit var authRepository: AuthRepository
    private lateinit var billingService: BillingService
    private lateinit var sessionTimeoutService: SessionTimeoutService
    private lateinit var viewModel: AuthViewModel

    @BeforeEach
    fun setup() {
        Dispatchers.setMain(testDispatcher)
        authRepository = mockk(relaxed = true)
        billingService = mockk(relaxed = true)
        sessionTimeoutService = mockk(relaxed = true)
        every { authRepository.sessionStatus } returns emptyFlow()
        viewModel = AuthViewModel(
            authRepository,
            billingService,
            sessionTimeoutService,
            SecondFactorGate(),
        )
    }

    @AfterEach
    fun tearDown() {
        Dispatchers.resetMain()
    }

    // --- Apple Sign-In (XPLAT-012) ---

    @Test
    fun `Apple sign-in hands off to the repository and shows nothing when the browser opens`() = runTest {
        coEvery { authRepository.signInWithApple() } returns Result.success(Unit)

        viewModel.signInWithApple()
        advanceUntilIdle()

        coVerify(exactly = 1) { authRepository.signInWithApple() }
        assertNull(viewModel.errorMessage.value)
        // No spinner left behind: the session arrives later, via the callback.
        assertFalse(viewModel.isSigningIn.value)
    }

    @Test
    fun `Apple sign-in that cannot open the browser says so instead of failing silently`() = runTest {
        coEvery { authRepository.signInWithApple() } returns
            Result.failure(IllegalStateException("No activity found to handle Intent"))

        viewModel.signInWithApple()
        advanceUntilIdle()

        assertEquals(AuthViewModel.APPLE_SIGN_IN_FAILED_MESSAGE, viewModel.errorMessage.value)
    }

    @Nested
    inner class EmailValidation {

        @Test
        fun `empty email is valid (no error shown)`() {
            assertTrue(viewModel.isEmailValid(""))
        }

        @Test
        fun `valid email passes`() {
            assertTrue(viewModel.isEmailValid("user@example.com"))
        }

        @Test
        fun `valid email with subdomain passes`() {
            assertTrue(viewModel.isEmailValid("user@sub.example.com"))
        }

        @Test
        fun `email without @ fails`() {
            assertFalse(viewModel.isEmailValid("userexample.com"))
        }

        @Test
        fun `email without domain fails`() {
            assertFalse(viewModel.isEmailValid("user@"))
        }

        @Test
        fun `email without TLD fails`() {
            assertFalse(viewModel.isEmailValid("user@example"))
        }

        @Test
        fun `email with spaces fails`() {
            assertFalse(viewModel.isEmailValid("user @example.com"))
        }
    }

    @Nested
    inner class RateLimiting {

        @Test
        fun `not locked out initially`() {
            assertFalse(viewModel.isLockedOut)
            assertEquals(0, viewModel.lockoutSecondsRemaining.value)
        }

        @Test
        fun `lockout after max failed attempts`() = runTest {
            coEvery { authRepository.signIn(any(), any()) } returns Result.failure(TestSessions.authError("invalid_credentials"))

            // Attempt sign in 5 times (MAX_AUTH_ATTEMPTS = 5)
            // Use advanceTimeBy(1) instead of advanceUntilIdle() to avoid
            // completing the lockout countdown timer (60 × delay(1000))
            repeat(5) {
                viewModel.signIn("bad@test.com", "wrongpass")
                advanceTimeBy(1)
            }

            assertTrue(viewModel.isLockedOut)
            assertTrue(viewModel.lockoutSecondsRemaining.value > 0)
        }

        @Test
        fun `the lockout is announced when it starts and when it ends, not every second`() = runTest {
            coEvery { authRepository.signIn(any(), any()) } returns Result.failure(TestSessions.authError("invalid_credentials"))
            val announced = mutableListOf<String?>()
            backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
                viewModel.lockoutNotice.collect { announced += it }
            }

            repeat(5) {
                viewModel.signIn("bad@test.com", "wrongpass")
                advanceTimeBy(1)
            }
            // Typing during the wait must not take the notice away.
            viewModel.onFormChanged()
            advanceTimeBy(Config.AUTH_LOCKOUT_SECONDS * 1000L + 1)

            assertFalse(viewModel.isLockedOut)
            assertEquals(
                listOf(null, AuthViewModel.LOCKOUT_STARTED_MESSAGE, AuthViewModel.LOCKOUT_ENDED_MESSAGE),
                announced,
            )
            viewModel.onFormChanged()
            assertNull(viewModel.lockoutNotice.value)
        }

        @Test
        fun `five dead connections are not five wrong passwords`() = runTest {
            coEvery { authRepository.signIn(any(), any()) } returns Result.failure(IOException("no route"))

            repeat(5) {
                viewModel.signIn("ada@example.com", "Abcdefg1!")
                advanceTimeBy(1)
            }

            assertFalse(viewModel.isLockedOut)
            assertEquals(AuthErrorMapper.NETWORK_MESSAGE, viewModel.errorMessage.value)
        }

        @Test
        fun `sign in blocked when locked out`() = runTest {
            coEvery { authRepository.signIn(any(), any()) } returns Result.failure(TestSessions.authError("invalid_credentials"))

            // Trigger lockout
            repeat(5) {
                viewModel.signIn("bad@test.com", "wrongpass")
                advanceTimeBy(1)
            }

            // Next attempt should be blocked (no additional repository call)
            val callCountBefore = 5 // already called 5 times
            viewModel.signIn("good@test.com", "goodpass")
            advanceTimeBy(1)

            coVerify(exactly = callCountBefore) { authRepository.signIn(any(), any()) }
        }
    }

    @Test
    fun `signIn calls repository on success`() = runTest {
        coEvery { authRepository.signIn(any(), any()) } returns Result.success(Unit)

        viewModel.signIn("user@test.com", "password123")
        advanceUntilIdle()

        coVerify { authRepository.signIn("user@test.com", "password123") }
    }

    @Nested
    inner class SignUpOutcomes {

        private val form = SignUpForm(
            email = " new@example.com ",
            password = "Abcdefg1!",
            confirmPassword = "Abcdefg1!",
            firstName = "Ada",
            interests = setOf("Music"),
            isAtLeast13 = true,
            acceptsTerms = true,
        )

        private fun signUp() = viewModel.signUp(form)

        @Test
        fun `an unticked required box stops sign-up and says which`() = runTest {
            viewModel.signUp(form.copy(isAtLeast13 = false))
            advanceUntilIdle()
            assertTrue(viewModel.showConsentErrors.value)

            viewModel.signUp(form.copy(password = "Password1", confirmPassword = "Password1"))
            advanceUntilIdle()
            assertEquals("Add a symbol, like ! or -.", viewModel.errorMessage.value)
            coVerify(exactly = 0) { authRepository.signUp(any()) }
        }

        @Test
        fun `confirmation required shows the check-your-email state, not an error`() = runTest {
            coEvery { authRepository.signUp(any()) } returns
                Result.success(SignUpOutcome.ConfirmationRequired("new@example.com"))

            signUp()
            advanceUntilIdle()

            assertEquals("new@example.com", viewModel.pendingConfirmationEmail.value)
            assertNull(viewModel.errorMessage.value)
            coVerify {
                authRepository.signUp(
                    SignUpRequest("new@example.com", "Abcdefg1!", "Ada", null, listOf("music"), marketingEmail = false),
                )
            }
        }

        @Test
        fun `signed in leaves no pending confirmation and no error`() = runTest {
            coEvery { authRepository.signUp(any()) } returns
                Result.success(SignUpOutcome.SignedIn)

            signUp()
            advanceUntilIdle()

            assertNull(viewModel.pendingConfirmationEmail.value)
            assertNull(viewModel.errorMessage.value)
        }

        @Test
        fun `a failed sign-up shows an error and no pending state`() = runTest {
            coEvery { authRepository.signUp(any()) } returns
                Result.failure(TestSessions.authError("user_already_exists"))

            signUp()
            advanceUntilIdle()

            assertNull(viewModel.pendingConfirmationEmail.value)
            assertEquals(
                "That address is already registered. Sign in instead, or reset your password if you have forgotten it.",
                viewModel.errorMessage.value,
            )
        }

        @Test
        fun `back to sign in clears the pending state`() = runTest {
            coEvery { authRepository.signUp(any()) } returns
                Result.success(SignUpOutcome.ConfirmationRequired("new@example.com"))
            signUp()
            advanceUntilIdle()

            viewModel.dismissConfirmationPending()

            assertNull(viewModel.pendingConfirmationEmail.value)
        }
    }

    @Test
    fun `resend verification asks for the signup mail, never a password reset`() = runTest {
        coEvery { authRepository.resendSignUpConfirmation(any()) } returns Result.success(Unit)

        viewModel.resendVerification("new@example.com")
        advanceUntilIdle()

        coVerify(exactly = 1) { authRepository.resendSignUpConfirmation("new@example.com") }
        coVerify(exactly = 0) { authRepository.resetPassword(any()) }
        assertEquals("We sent another link to new@example.com.", viewModel.resendNotice.value)
        assertNull(viewModel.errorMessage.value)
    }

    @Test
    fun `an unconfirmed address opens the resend panel, and it stays`() = runTest {
        coEvery { authRepository.signIn(any(), any()) } returns
            Result.failure(TestSessions.authError("email_not_confirmed"))
        coEvery { authRepository.resendSignUpConfirmation(any()) } returns Result.success(Unit)

        viewModel.signIn(" new@example.com ", "Abcdefg1!")
        advanceUntilIdle()
        assertEquals("new@example.com", viewModel.pendingConfirmationEmail.value)

        viewModel.resendVerification("new@example.com")
        advanceTimeBy(1)
        assertEquals(AuthViewModel.RESEND_COOLDOWN_SECONDS, viewModel.resendSecondsRemaining.value)
        viewModel.resendVerification("new@example.com")
        advanceTimeBy(1)
        coVerify(exactly = 1) { authRepository.resendSignUpConfirmation(any()) }

        advanceUntilIdle()
        assertEquals(0, viewModel.resendSecondsRemaining.value)
        assertEquals("new@example.com", viewModel.pendingConfirmationEmail.value)
    }

    @Test
    fun `a reset request is trimmed and stays on screen until the form changes`() = runTest {
        coEvery { authRepository.resetPassword(any()) } returns Result.success(Unit)

        viewModel.resetPassword(" ada@example.com ")
        advanceUntilIdle()

        coVerify(exactly = 1) { authRepository.resetPassword("ada@example.com") }
        assertEquals("ada@example.com", viewModel.resetRequestedFor.value)
        viewModel.setPassword("x")
        assertNull(viewModel.resetRequestedFor.value)
    }

    @Test
    fun `the password is dropped once it has signed someone in`() = runTest {
        coEvery { authRepository.signIn(any(), any()) } returns Result.success(Unit)
        viewModel.setPassword("Abcdefg1!")
        viewModel.signIn(" ada@example.com ", viewModel.password.value)
        advanceUntilIdle()

        coVerify(exactly = 1) { authRepository.signIn("ada@example.com", "Abcdefg1!") }
        assertEquals("", viewModel.password.value)
    }

    @Test
    fun `no profile, admin or billing call while the two-step code is owed`() = runTest {
        every { authRepository.sessionStatus } returns flowOf(
            SessionStatus.Authenticated(
                TestSessions.session(aal = "aal1", factors = listOf(TestSessions.factor())), SessionSource.Storage,
            ),
        )
        val held = AuthViewModel(authRepository, billingService, sessionTimeoutService, SecondFactorGate())
        advanceUntilIdle()

        assertFalse(held.isAuthenticated.value)
        coVerify(exactly = 0) { authRepository.fetchProfile(any()) }
        coVerify(exactly = 0) { authRepository.checkAdminRole(any()) }
        coVerify(exactly = 0) { billingService.refreshBackendTier() }
    }

    @Test
    fun `clearError resets error message`() = runTest {
        coEvery { authRepository.signIn(any(), any()) } returns Result.failure(RuntimeException("Error"))
        viewModel.signIn("user@test.com", "pass")
        advanceUntilIdle()

        viewModel.clearError()
        advanceUntilIdle()

        assertEquals(null, viewModel.errorMessage.value)
    }
}

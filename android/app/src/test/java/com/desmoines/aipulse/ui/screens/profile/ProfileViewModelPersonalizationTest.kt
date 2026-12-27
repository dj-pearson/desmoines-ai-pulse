package com.desmoines.aipulse.ui.screens.profile

import com.desmoines.aipulse.data.repository.AuthRepository
import com.desmoines.aipulse.util.AnalyticsService
import com.desmoines.aipulse.util.ConsentService
import com.desmoines.aipulse.util.OnboardingPreferences
import com.desmoines.aipulse.util.SecondFactorGate
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import java.io.IOException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test

/**
 * The "Personalized suggestions" switch in Settings (XPLAT-016 AC2).
 *
 * get_personalized_recommendations_v2 answers no rows unless the account's
 * communication_preferences.event_recommendations is true, and before this the
 * app had no way to set it: an Android user who never visited the web could not
 * get a personalized For You at all.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class ProfileViewModelPersonalizationTest {

    private val testDispatcher = StandardTestDispatcher()
    private lateinit var consentService: ConsentService
    private lateinit var analyticsService: AnalyticsService
    private lateinit var authRepository: AuthRepository
    private lateinit var onboardingPreferences: OnboardingPreferences

    @BeforeEach
    fun setup() {
        Dispatchers.setMain(testDispatcher)
        consentService = mockk(relaxed = true)
        analyticsService = mockk(relaxed = true)
        authRepository = mockk(relaxed = true)
        onboardingPreferences = mockk(relaxed = true)
        every { consentService.locationConsent } returns MutableStateFlow(false)
        every { consentService.analyticsConsent } returns MutableStateFlow(true)
        every { authRepository.sessionStatus } returns null
        // Result is a value class; a relaxed mock cannot produce one.
        coEvery { authRepository.fetchProfile(any()) } returns Result.success(null)
        coEvery { authRepository.isPersonalizationEnabled(any()) } returns Result.success(false)
        coEvery { authRepository.setPersonalizationEnabled(any(), any()) } returns Result.success(Unit)
    }

    @AfterEach
    fun tearDown() = Dispatchers.resetMain()

    private fun vm() = ProfileViewModel(authRepository, onboardingPreferences, consentService, analyticsService, mockk(), SecondFactorGate())

    /** Signed in as user-1 with the switch read as [stored]. */
    private fun TestScope.loaded(stored: Boolean): ProfileViewModel {
        every { authRepository.currentUserId } returns "user-1"
        coEvery { authRepository.isPersonalizationEnabled("user-1") } returns Result.success(stored)
        return vm().also {
            it.loadProfile()
            advanceUntilIdle()
        }
    }

    @Test
    fun `starts unread, and can't be switched until it is read`() = runTest(testDispatcher) {
        every { authRepository.currentUserId } returns "user-1"
        val viewModel = vm()
        assertEquals(PreferenceSwitch(), viewModel.personalization.value)
        assertFalse(viewModel.personalization.value.canToggle)

        viewModel.setPersonalization(true)
        advanceUntilIdle()
        coVerify(exactly = 0) { authRepository.setPersonalizationEnabled(any(), any()) }
    }

    @Test
    fun `loading a profile seeds the switch from the server`() = runTest(testDispatcher) {
        assertEquals(true, loaded(stored = true).personalization.value.enabled)
        assertEquals(false, loaded(stored = false).personalization.value.enabled)
    }

    @Test
    fun `a failed read isn't Off, writes nothing, and Retry reads it again`() = runTest(testDispatcher) {
        every { authRepository.currentUserId } returns "user-1"
        coEvery { authRepository.isPersonalizationEnabled("user-1") } returnsMany
            listOf(Result.failure(IOException("offline")), Result.success(true))

        val viewModel = vm()
        viewModel.loadProfile()
        advanceUntilIdle()
        assertEquals(PreferenceSwitch(enabled = null, loadFailed = true), viewModel.personalization.value)

        viewModel.setPersonalization(true)
        advanceUntilIdle()
        coVerify(exactly = 0) { authRepository.setPersonalizationEnabled(any(), any()) }

        viewModel.loadPersonalization()
        assertEquals(PreferenceSwitch(), viewModel.personalization.value)
        advanceUntilIdle()
        assertEquals(PreferenceSwitch(enabled = true), viewModel.personalization.value)
    }

    @Test
    fun `a failed refresh keeps what was read`() = runTest(testDispatcher) {
        val viewModel = loaded(stored = true)
        coEvery { authRepository.isPersonalizationEnabled("user-1") } returns Result.failure(IOException("offline"))
        viewModel.loadProfile()
        advanceUntilIdle()
        assertEquals(PreferenceSwitch(enabled = true), viewModel.personalization.value)
    }

    @Test
    fun `the next account never sees the last one's value, even from a late answer`() = runTest(testDispatcher) {
        val viewModel = loaded(stored = true)

        // user-1's refresh is still out when user-2 signs in.
        val late = CompletableDeferred<Result<Boolean>>()
        coEvery { authRepository.isPersonalizationEnabled("user-1") } coAnswers { late.await() }
        coEvery { authRepository.isPersonalizationEnabled("user-2") } returns Result.failure(IOException("offline"))
        viewModel.loadProfile()
        runCurrent()
        every { authRepository.currentUserId } returns "user-2"
        viewModel.loadProfile()
        assertNull(viewModel.personalization.value.enabled)

        late.complete(Result.success(true))
        advanceUntilIdle()
        assertEquals(PreferenceSwitch(loadFailed = true), viewModel.personalization.value)
    }

    @Test
    fun `turning it on writes through to the profile`() = runTest(testDispatcher) {
        val viewModel = loaded(stored = false)
        viewModel.setPersonalization(true)
        assertEquals(PreferenceSwitch(enabled = true, isSaving = true), viewModel.personalization.value)
        advanceUntilIdle()

        coVerify { authRepository.setPersonalizationEnabled("user-1", true) }
        assertEquals(PreferenceSwitch(enabled = true), viewModel.personalization.value)
    }

    @Test
    fun `a failed write rolls the switch back and says so`() = runTest(testDispatcher) {
        coEvery { authRepository.setPersonalizationEnabled(any(), any()) } returns
            Result.failure(IllegalStateException("offline"))

        val viewModel = loaded(stored = false)
        viewModel.setPersonalization(true)
        advanceUntilIdle()

        assertEquals(false, viewModel.personalization.value.enabled, "switch stayed on after the write failed")
        assertNotNull(viewModel.personalization.value.error, "a silent failure on a consent control")
    }

    @Test
    fun `signed out, nothing changes and no repository call is made`() = runTest(testDispatcher) {
        every { authRepository.currentUserId } returns null

        val viewModel = vm()
        viewModel.setPersonalization(true)
        advanceUntilIdle()

        coVerify(exactly = 0) { authRepository.setPersonalizationEnabled(any(), any()) }
        assertNull(viewModel.personalization.value.enabled)
    }
}

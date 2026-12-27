package com.desmoines.aipulse.ui.screens.profile

import com.desmoines.aipulse.data.repository.AuthRepository
import com.desmoines.aipulse.testing.TestSessions
import com.desmoines.aipulse.util.SecondFactorGate
import io.github.jan.supabase.auth.status.SessionSource
import io.github.jan.supabase.auth.status.SessionStatus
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
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test

/**
 * The email opt-outs have to reach the server (WEB-LEGAL-012 AC4), and each has
 * to say what the server holds. Replaces ProfileViewModelEmailConsentTest: the
 * one switch it covered is now two.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class EmailPreferencesViewModelTest {

    private val dispatcher = StandardTestDispatcher()
    private val repository = mockk<AuthRepository>(relaxed = true)
    private val status = MutableStateFlow<SessionStatus>(
        SessionStatus.Authenticated(TestSessions.session(), SessionSource.Storage),
    )

    @BeforeEach
    fun setup() {
        Dispatchers.setMain(dispatcher)
        every { repository.sessionStatus } returns status
        coEvery { repository.isWeeklyDigestEnabled(any()) } returns Result.success(true)
        coEvery { repository.isEmailMarketingAllowed(any()) } returns Result.success(true)
        coEvery { repository.setWeeklyDigestEnabled(any(), any()) } returns Result.success(Unit)
        coEvery { repository.setEmailMarketingAllowed(any(), any()) } returns Result.success(Unit)
    }

    @AfterEach
    fun tearDown() = Dispatchers.resetMain()

    private fun viewModel() = EmailPreferencesViewModel(repository, SecondFactorGate())

    @Test
    fun `turning the weekly email off writes the key the digest reads`() = runTest(dispatcher) {
        val vm = viewModel()
        advanceUntilIdle()
        vm.setWeekly(false)
        advanceUntilIdle()

        coVerify(exactly = 1) { repository.setWeeklyDigestEnabled("user-1", false) }
        coVerify(exactly = 0) { repository.setEmailMarketingAllowed(any(), any()) }
        assertEquals(false, vm.state.value.weekly.enabled)
    }

    @Test
    fun `the account switch writes the other one`() = runTest(dispatcher) {
        val vm = viewModel()
        advanceUntilIdle()
        vm.setAccount(false)
        advanceUntilIdle()

        coVerify(exactly = 1) { repository.setEmailMarketingAllowed("user-1", false) }
        assertEquals(true, vm.state.value.weekly.enabled)
    }

    @Test
    fun `neither moves before its value is known`() = runTest(dispatcher) {
        val slow = CompletableDeferred<Result<Boolean>>()
        coEvery { repository.isWeeklyDigestEnabled(any()) } coAnswers { slow.await() }
        val vm = viewModel()
        advanceUntilIdle()

        assertFalse(vm.state.value.weekly.canToggle)
        vm.setWeekly(true)
        advanceUntilIdle()
        coVerify(exactly = 0) { repository.setWeeklyDigestEnabled(any(), any()) }
    }

    @Test
    fun `a failed read is not off, and Retry reads again`() = runTest(dispatcher) {
        coEvery { repository.isWeeklyDigestEnabled(any()) } returnsMany
            listOf(Result.failure(IOException("offline")), Result.success(true))
        val vm = viewModel()
        advanceUntilIdle()

        assertNull(vm.state.value.weekly.enabled)
        assertTrue(vm.state.value.weekly.loadFailed)
        assertEquals(true, vm.state.value.account.enabled)

        vm.loadWeekly()
        advanceUntilIdle()
        assertEquals(PreferenceSwitch(enabled = true), vm.state.value.weekly)
    }

    @Test
    fun `a failed write moves back and says so`() = runTest(dispatcher) {
        coEvery { repository.setWeeklyDigestEnabled(any(), any()) } returns Result.failure(IOException("offline"))
        val vm = viewModel()
        advanceUntilIdle()
        vm.setWeekly(false)
        assertEquals(false, vm.state.value.weekly.enabled)
        advanceUntilIdle()

        assertEquals(true, vm.state.value.weekly.enabled)
        assertNotNull(vm.state.value.weekly.error)
    }

    @Test
    fun `signed out there is nothing to show or write`() = runTest(dispatcher) {
        val vm = viewModel()
        advanceUntilIdle()
        status.value = SessionStatus.NotAuthenticated(isSignOut = true)
        advanceUntilIdle()

        assertEquals(EmailPreferencesState(), vm.state.value)
        vm.setAccount(false)
        advanceUntilIdle()
        coVerify(exactly = 0) { repository.setEmailMarketingAllowed(any(), any()) }
    }
}

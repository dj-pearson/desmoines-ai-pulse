package com.desmoines.aipulse.ui.screens.auth

import com.desmoines.aipulse.data.remote.TwoStepChallenge
import com.desmoines.aipulse.data.repository.AuthRepository
import com.desmoines.aipulse.testing.TestSessions
import com.desmoines.aipulse.util.SecondFactorGate
import io.github.jan.supabase.auth.SignOutScope
import io.github.jan.supabase.auth.status.SessionSource
import io.github.jan.supabase.auth.status.SessionStatus
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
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
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test

@OptIn(ExperimentalCoroutinesApi::class)
class TwoStepViewModelTest {

    private val dispatcher = StandardTestDispatcher()
    private val repository = mockk<AuthRepository>(relaxed = true)
    private val owed = authenticated("aal1")
    private val status = MutableStateFlow<SessionStatus>(owed)

    private fun authenticated(aal: String) = SessionStatus.Authenticated(
        TestSessions.session(aal = aal, factors = listOf(TestSessions.factor())), SessionSource.Storage,
    )

    private fun challenge(id: String, expiresAt: Long = Long.MAX_VALUE) = TwoStepChallenge("factor-1", id, expiresAt)

    @BeforeEach
    fun setup() {
        Dispatchers.setMain(dispatcher)
        every { repository.sessionStatus } returns status
        coEvery { repository.startTwoStep(any()) } returnsMany
            listOf(Result.success(challenge("c1")), Result.success(challenge("c2")))
        coEvery { repository.verifyTwoStep(any(), any()) } returns Result.success(Unit)
        coEvery { repository.signOut(any()) } returns Result.success(Unit)
    }

    @AfterEach
    fun tearDown() = Dispatchers.resetMain()

    private fun viewModel() = TwoStepViewModel(repository, SecondFactorGate())

    @Test
    fun `the prompt stands until an aal2 session arrives`() = runTest(dispatcher) {
        val vm = viewModel()
        advanceUntilIdle()
        assertTrue(vm.state.value.isOwed)

        vm.setCode("123 456")
        advanceUntilIdle()
        coVerify(exactly = 1) { repository.verifyTwoStep(challenge("c1"), "123456") }
        assertTrue(vm.state.value.isOwed)

        status.value = authenticated("aal2")
        advanceUntilIdle()
        assertEquals(TwoStepState(), vm.state.value)
    }

    @Test
    fun `a wrong code says so and can be tried again on the same challenge`() = runTest(dispatcher) {
        coEvery { repository.verifyTwoStep(any(), "111111") } returns
            Result.failure(TestSessions.authError("mfa_verification_failed", status = 422))
        val vm = viewModel()
        advanceUntilIdle()
        vm.setCode("111111")
        advanceUntilIdle()
        assertEquals("That code didn't match. Check your authenticator app and try again.", vm.state.value.errorMessage)
        assertEquals("", vm.state.value.code)

        vm.setCode("123456")
        advanceUntilIdle()
        assertNull(vm.state.value.errorMessage)
        coVerify(exactly = 1) { repository.startTwoStep("factor-1") }
    }

    @Test
    fun `an expired challenge is replaced without asking twice`() = runTest(dispatcher) {
        coEvery { repository.verifyTwoStep(challenge("c1"), any()) } returns
            Result.failure(TestSessions.authError("mfa_challenge_expired", status = 422))
        val vm = viewModel()
        advanceUntilIdle()
        vm.setCode("123456")
        advanceUntilIdle()

        coVerify(exactly = 1) { repository.verifyTwoStep(challenge("c2"), "123456") }
        assertNull(vm.state.value.errorMessage)
        assertFalse(vm.state.value.isVerifying)
    }

    @Test
    fun `leaving signs out this phone only`() = runTest(dispatcher) {
        val vm = viewModel()
        advanceUntilIdle()
        vm.useDifferentAccount()
        advanceUntilIdle()
        coVerify(exactly = 1) { repository.signOut(SignOutScope.LOCAL) }
    }
}

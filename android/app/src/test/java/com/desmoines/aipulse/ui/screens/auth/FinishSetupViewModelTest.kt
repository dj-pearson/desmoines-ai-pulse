package com.desmoines.aipulse.ui.screens.auth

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
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test

@OptIn(ExperimentalCoroutinesApi::class)
class FinishSetupViewModelTest {

    private val dispatcher = StandardTestDispatcher()
    private val repository = mockk<AuthRepository>(relaxed = true)

    @BeforeEach
    fun setup() {
        Dispatchers.setMain(dispatcher)
        coEvery { repository.hasAcceptedTerms(any()) } returns Result.success(false)
        coEvery { repository.finishOAuthSetup(any(), any(), any()) } returns Result.success(Unit)
    }

    @AfterEach
    fun tearDown() = Dispatchers.resetMain()

    private fun viewModel(providers: List<String> = listOf("google"), metadata: JsonObject? = null): FinishSetupViewModel {
        every { repository.sessionStatus } returns MutableStateFlow(
            SessionStatus.Authenticated(
                TestSessions.session(providers = providers, userMetadata = metadata), SessionSource.External,
            ),
        )
        return FinishSetupViewModel(repository, SecondFactorGate())
    }

    @Test
    fun `a Google account with no terms row is asked once`() = runTest(dispatcher) {
        val vm = viewModel()
        advanceUntilIdle()
        assertTrue(vm.state.value.isNeeded)

        vm.finish(isAtLeast13 = true, acceptsTerms = true, marketingEmail = false, personalization = true)
        advanceUntilIdle()
        coVerify(exactly = 1) { repository.finishOAuthSetup("user-1", false, true) }
        assertFalse(vm.state.value.isNeeded)
    }

    @Test
    fun `nobody else is asked`() = runTest(dispatcher) {
        val email = viewModel(providers = listOf("email"))
        val alreadyAgreed = viewModel(
            metadata = JsonObject(mapOf("consent" to JsonObject(mapOf("terms_accepted" to JsonPrimitive(true))))),
        )
        advanceUntilIdle()
        assertFalse(email.state.value.isNeeded)
        assertFalse(alreadyAgreed.state.value.isNeeded)
        coVerify(exactly = 0) { repository.hasAcceptedTerms(any()) }

        coEvery { repository.hasAcceptedTerms(any()) } returns Result.success(true)
        val withRow = viewModel()
        advanceUntilIdle()
        assertFalse(withRow.state.value.isNeeded)
    }

    @Test
    fun `a check that fails lets the person in`() = runTest(dispatcher) {
        coEvery { repository.hasAcceptedTerms(any()) } returns Result.failure(IOException("x"))
        val vm = viewModel()
        advanceUntilIdle()
        assertFalse(vm.state.value.isNeeded)
    }

    @Test
    fun `both required boxes have to be ticked`() = runTest(dispatcher) {
        val vm = viewModel()
        advanceUntilIdle()
        vm.finish(isAtLeast13 = true, acceptsTerms = false, marketingEmail = true, personalization = true)
        advanceUntilIdle()
        assertTrue(vm.state.value.showErrors)
        coVerify(exactly = 0) { repository.finishOAuthSetup(any(), any(), any()) }
    }

    @Test
    fun `a record that couldn't be written keeps the screen up`() = runTest(dispatcher) {
        coEvery { repository.finishOAuthSetup(any(), any(), any()) } returns Result.failure(IOException("x"))
        val vm = viewModel()
        advanceUntilIdle()
        vm.finish(true, true, false, false)
        advanceUntilIdle()
        assertTrue(vm.state.value.isNeeded)
        assertNotNull(vm.state.value.errorMessage)
    }
}

package com.desmoines.aipulse.ui.screens.profile

import com.desmoines.aipulse.R
import com.desmoines.aipulse.data.model.TasteSignal
import com.desmoines.aipulse.data.repository.AuthRepository
import com.desmoines.aipulse.data.repository.ForYouRepository
import com.desmoines.aipulse.data.repository.TasteSignalsRepository
import com.desmoines.aipulse.testing.TestSessions
import com.desmoines.aipulse.ui.screens.home.ForYouViewModel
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
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test

@OptIn(ExperimentalCoroutinesApi::class)
class TasteSignalsViewModelTest {

    private val dispatcher = StandardTestDispatcher()
    private val repository = mockk<TasteSignalsRepository>()
    private val authRepository = mockk<AuthRepository>(relaxed = true)

    private val music = TasteSignal("Music", likes = 6, saves = 2)
    private val sports = TasteSignal("Sports", skips = 4, direction = TasteSignal.LESS)

    @BeforeEach
    fun setup() {
        Dispatchers.setMain(dispatcher)
        every { authRepository.sessionStatus } returns
            flowOf(SessionStatus.Authenticated(TestSessions.session(), SessionSource.Storage))
        coEvery { repository.fetch() } returns Result.success(listOf(music, sports))
        coEvery { repository.forget(any()) } returns Result.success(Unit)
    }

    @AfterEach
    fun tearDown() = Dispatchers.resetMain()

    private fun viewModel() = TasteSignalsViewModel(repository, authRepository, SecondFactorGate())

    @Test
    fun `a backend without the function never shows the link`() = runTest(dispatcher) {
        coEvery { repository.fetch() } returns Result.success(null)
        val vm = viewModel()
        assertFalse(vm.state.value.showsLink)
        advanceUntilIdle()
        assertFalse(vm.state.value.showsLink)
        coVerify(exactly = 1) { repository.fetch() }
    }

    @Test
    fun `a failed read keeps the link, and Retry reads again`() = runTest(dispatcher) {
        coEvery { repository.fetch() } returnsMany listOf(Result.failure(IOException("x")), Result.success(emptyList()))
        val vm = viewModel()
        advanceUntilIdle()
        assertTrue(vm.state.value.showsLink)
        assertEquals(TasteSignalsState.Load.FAILED, vm.state.value.load)
        vm.load()
        advanceUntilIdle()
        assertEquals(TasteSignalsState.Load.READY, vm.state.value.load)
    }

    @Test
    fun `a removal is immediate`() = runTest(dispatcher) {
        val vm = viewModel()
        advanceUntilIdle()
        vm.remove(music)
        assertEquals(listOf(sports), vm.state.value.signals)
        advanceUntilIdle()
        coVerify(exactly = 1) { repository.forget("Music") }
    }

    @Test
    fun `a refused removal comes back with a message`() = runTest(dispatcher) {
        coEvery { repository.forget(any()) } returns Result.failure(IOException("x"))
        val vm = viewModel()
        advanceUntilIdle()
        vm.clearAll()
        assertTrue(vm.state.value.signals.isEmpty())
        advanceUntilIdle()
        assertEquals(listOf(music, sports), vm.state.value.signals)
        assertEquals(TasteSignalsViewModel.REMOVE_FAILED_MESSAGE, vm.state.value.message)
    }

    @Test
    fun `removing the nameless category doesn't clear everything`() = runTest(dispatcher) {
        val nameless = TasteSignal(null, opens = 1)
        coEvery { repository.fetch() } returns Result.success(listOf(nameless, music))
        val vm = viewModel()
        advanceUntilIdle()
        vm.remove(nameless)
        advanceUntilIdle()
        coVerify(exactly = 1) { repository.forget("") }
        coVerify(exactly = 0) { repository.forget(null) }
    }

    @Test
    fun `an open For You rail reloads when asked`() = runTest(dispatcher) {
        val requests = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
        val forYou = mockk<ForYouRepository>()
        every { forYou.refreshRequests } returns requests
        coEvery { forYou.fetchForYou(any(), any(), any()) } returns Result.failure(IOException("x"))
        val rail = ForYouViewModel(forYou, authRepository)
        advanceUntilIdle()

        requests.tryEmit(Unit)
        advanceUntilIdle()
        coVerify(exactly = 0) { forYou.fetchForYou(any(), any(), any()) }

        rail.loadIfNeeded()
        advanceUntilIdle()
        requests.tryEmit(Unit)
        advanceUntilIdle()
        coVerify(exactly = 2) { forYou.fetchForYou(any(), any(), any()) }
    }

    // MARK: - Wording

    // What Resources.getQuantityString answers in English for these plurals.
    private val english = { id: Int, count: Int ->
        val noun = mapOf(
            R.plurals.taste_likes to "like", R.plurals.taste_boosts to "boost", R.plurals.taste_saves to "save",
            R.plurals.taste_opens to "open", R.plurals.taste_views to "view", R.plurals.taste_skips to "skip",
        ).getValue(id)
        "$count $noun${if (count == 1) "" else "s"}"
    }

    @Test
    fun `counts are said in words, one and many`() {
        assertEquals("Music: 6 likes, 2 saves", TasteSignalWording.describe(music, english))
        assertEquals("Music: 1 like, 1 skip", TasteSignalWording.describe(TasteSignal("Music", likes = 1, skips = 1), english))
        assertEquals("Showing you less Sports: 4 skips", TasteSignalWording.describe(sports, english))
        assertEquals("Other events: 1 view", TasteSignalWording.describe(TasteSignal(" ", views = 1), english))
    }
}

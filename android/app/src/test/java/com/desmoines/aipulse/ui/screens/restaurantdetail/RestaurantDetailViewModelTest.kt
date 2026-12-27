package com.desmoines.aipulse.ui.screens.restaurantdetail

import com.desmoines.aipulse.data.model.Restaurant
import com.desmoines.aipulse.data.remote.EntityNotFoundException
import com.desmoines.aipulse.data.remote.ReportLimitException
import com.desmoines.aipulse.data.repository.AuthRepository
import com.desmoines.aipulse.data.repository.RestaurantsRepository
import com.desmoines.aipulse.ui.components.DetailLoadState
import com.desmoines.aipulse.util.NetworkMonitor
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import java.io.IOException

@OptIn(ExperimentalCoroutinesApi::class)
class RestaurantDetailViewModelTest {

    private val dispatcher = StandardTestDispatcher()
    private val repository = mockk<RestaurantsRepository>()
    private val connected = MutableStateFlow(true)
    private val narrow = Restaurant(id = "r1", name = "Harbinger")
    private val full = narrow.copy(phone = "515-555-0100")

    @BeforeEach
    fun setup() {
        Dispatchers.setMain(dispatcher)
        coEvery { repository.cachedRestaurant(any()) } returns null
    }

    @AfterEach
    fun tearDown() = Dispatchers.resetMain()

    private fun vm(): RestaurantDetailViewModel {
        val network = mockk<NetworkMonitor>()
        every { network.isConnected } returns connected
        val auth = mockk<AuthRepository>()
        every { auth.currentUserId } returns null
        return RestaurantDetailViewModel(
            repository, mockk(relaxed = true), mockk(relaxed = true), auth, mockk(relaxed = true), network,
        )
    }

    @Test
    fun `it starts loading, shows the saved copy, and finishes only with the full row`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        coEvery { repository.cachedRestaurant("r1") } returns narrow
        coEvery { repository.fetchRestaurant("r1") } coAnswers { gate.await(); Result.success(full) }
        val vm = vm()
        assertEquals(DetailLoadState.Loading<Restaurant>(), vm.state.value)
        vm.loadRestaurant("r1")
        runCurrent()
        assertEquals(DetailLoadState.Loading(narrow), vm.state.value)
        gate.complete(Unit)
        advanceUntilIdle()
        assertEquals(DetailLoadState.Loaded(full), vm.state.value)
    }

    @Test
    fun `a missing row and a failed request are different answers`() = runTest(dispatcher) {
        coEvery { repository.fetchRestaurant("gone") } returns Result.failure(EntityNotFoundException("gone"))
        coEvery { repository.fetchRestaurant("r1") } returns Result.failure(IOException("offline"))
        val vm = vm()
        vm.loadRestaurant("gone")
        advanceUntilIdle()
        assertEquals(DetailLoadState.NotFound, vm.state.value)
        vm.loadRestaurant("r1")
        advanceUntilIdle()
        assertEquals(DetailLoadState.Failed, vm.state.value)
    }

    @Test
    fun `a failed page and an offline copy load again when the connection returns`() = runTest(dispatcher) {
        connected.value = false
        coEvery { repository.fetchRestaurant("r1") } returns Result.failure(IOException()) andThen
            Result.success(narrow) andThen Result.success(full)
        val vm = vm()
        vm.loadRestaurant("r1")
        advanceUntilIdle()
        assertEquals(DetailLoadState.Failed, vm.state.value)
        vm.retry()
        advanceUntilIdle()
        assertEquals(DetailLoadState.Loaded(narrow, isSavedCopy = true), vm.state.value)
        connected.value = true
        advanceUntilIdle()
        assertEquals(DetailLoadState.Loaded(full), vm.state.value)
    }

    @Test
    fun `a request that fails while connected shows the saved copy as one, and retry finishes it`() = runTest(dispatcher) {
        coEvery { repository.cachedRestaurant("r1") } returns narrow
        coEvery { repository.fetchRestaurant("r1") } returns Result.failure(IOException("timeout")) andThen
            Result.success(full)
        val vm = vm()
        vm.loadRestaurant("r1")
        advanceUntilIdle()
        assertEquals(DetailLoadState.Loaded(narrow, isSavedCopy = true), vm.state.value)
        vm.retry()
        advanceUntilIdle()
        assertEquals(DetailLoadState.Loaded(full), vm.state.value)
    }

    @Test
    fun `a missing row is missing even when a copy is saved`() = runTest(dispatcher) {
        coEvery { repository.cachedRestaurant("gone") } returns narrow
        coEvery { repository.fetchRestaurant("gone") } returns Result.failure(EntityNotFoundException("gone"))
        val vm = vm()
        vm.loadRestaurant("gone")
        advanceUntilIdle()
        assertEquals(DetailLoadState.NotFound, vm.state.value)
    }

    @Test
    fun `a report says what happened and never that the listing changed`() = runTest(dispatcher) {
        coEvery { repository.fetchRestaurant("r1") } returns Result.success(full)
        coEvery { repository.reportClosed("r1", any()) } returns Result.failure(IOException()) andThen
            Result.failure(ReportLimitException("You already reported this restaurant today")) andThen
            Result.success(Unit)
        val vm = vm()
        vm.loadRestaurant("r1")
        advanceUntilIdle()
        vm.openReport()
        vm.setReportNote("Windows papered over ")
        vm.setReportNote("x".repeat(501))
        assertEquals("Windows papered over ", vm.report.value.note)

        vm.sendReport()
        advanceUntilIdle()
        assertEquals("We couldn't send that. Please try again in a minute.", vm.report.value.error)
        vm.sendReport()
        advanceUntilIdle()
        assertEquals("You already reported this restaurant today", vm.report.value.error)
        vm.sendReport()
        advanceUntilIdle()
        assertNull(vm.report.value.error)
        assertEquals(
            "Thanks. We received your report and will check Harbinger. The listing hasn't been changed.",
            vm.report.value.sentMessage,
        )
        vm.sendReport()
        advanceUntilIdle()
        coVerify(exactly = 3) { repository.reportClosed("r1", "Windows papered over") }
    }
}

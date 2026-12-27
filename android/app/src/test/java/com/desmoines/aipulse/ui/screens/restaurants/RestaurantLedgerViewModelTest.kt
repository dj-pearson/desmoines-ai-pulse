package com.desmoines.aipulse.ui.screens.restaurants

import com.desmoines.aipulse.data.model.AreaFollows
import com.desmoines.aipulse.data.model.LEDGER_BLURB
import com.desmoines.aipulse.data.model.LedgerEntry
import com.desmoines.aipulse.data.model.LedgerKind
import com.desmoines.aipulse.data.model.RestaurantArea
import com.desmoines.aipulse.data.remote.RestaurantsRemoteDataSource
import com.desmoines.aipulse.data.repository.AreaFollowsStore
import com.desmoines.aipulse.data.repository.RestaurantLedgerRepository
import com.desmoines.aipulse.util.NetworkMonitor
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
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
import java.io.IOException
import java.time.Instant

@OptIn(ExperimentalCoroutinesApi::class)
class RestaurantLedgerViewModelTest {

    private val dispatcher = StandardTestDispatcher()
    private var time = Instant.parse("2026-12-20T18:00:00Z")
    private val remote = mockk<RestaurantsRemoteDataSource>()
    private val repository = RestaurantLedgerRepository(remote).also { it.clock = { time } }
    private val connected = MutableStateFlow(true)

    private val store = object : AreaFollowsStore {
        override val follows = MutableStateFlow(AreaFollows())
        override suspend fun follow(areas: Set<RestaurantArea>, seen: Set<String>) {
            follows.value = AreaFollows(areas, seen)
        }
        override suspend fun markSeen(seen: Set<String>) = follows.update { it.copy(seen = seen) }
    }

    private fun entry(id: String, kind: String, city: String) = LedgerEntry(
        entryId = id, rawKind = kind, name = id, city = city, eventDate = "2026-12-03", dateBasis = "opening_date",
    )

    private val ankeny = entry("a", "opened", "Ankeny")
    private val clive = entry("b", "closed", "Clive")

    @BeforeEach
    fun setup() {
        Dispatchers.setMain(dispatcher)
        coEvery { remote.fetchLedger() } returns listOf(ankeny, clive)
    }

    @AfterEach
    fun tearDown() = Dispatchers.resetMain()

    private fun vm(): RestaurantLedgerViewModel {
        val network = mockk<NetworkMonitor>()
        every { network.isConnected } returns connected
        return RestaurantLedgerViewModel(repository, store, network)
    }

    private fun RestaurantLedgerViewModel.ids() = state.value.entries.map { it.entryId }

    @Test
    fun `kind and area narrow the list, and clearing brings it back`() = runTest(dispatcher) {
        val vm = vm()
        assertEquals(LedgerLoad.Loading, vm.state.value.load)
        advanceUntilIdle()
        assertEquals(listOf("a", "b"), vm.ids())
        vm.setKind(LedgerKind.CLOSED)
        assertEquals(listOf("b"), vm.ids())
        vm.toggleArea(RestaurantArea.ANKENY)
        assertEquals(emptyList<String>(), vm.ids())
        vm.clearFilters()
        assertEquals(listOf("a", "b"), vm.ids())
    }

    @Test
    fun `a kind this build doesn't know is left out`() = runTest(dispatcher) {
        coEvery { remote.fetchLedger() } returns listOf(ankeny, entry("z", "relocated", "Ankeny"))
        val vm = vm()
        advanceUntilIdle()
        assertEquals(listOf("a"), vm.ids())
    }

    @Test
    fun `following an area opens there next time and marks what is new`() = runTest(dispatcher) {
        val first = vm()
        advanceUntilIdle()
        first.toggleArea(RestaurantArea.ANKENY)
        first.followSelection()
        advanceUntilIdle()
        assertTrue(first.state.value.isFollowingSelection)
        assertEquals(emptySet<String>(), first.state.value.newKeys)

        time = time.plusSeconds(3600)
        coEvery { remote.fetchLedger() } returns listOf(entry("n", "opened", "Ankeny"), entry("m", "closed", "Clive"), ankeny, clive)
        val second = vm()
        advanceUntilIdle()
        assertEquals(setOf(RestaurantArea.ANKENY), second.state.value.areas)
        assertEquals(listOf("n", "a"), second.ids())
        assertEquals(setOf("n:opened"), second.state.value.newKeys)

        // Seen now, so a third visit has nothing new.
        val third = vm()
        advanceUntilIdle()
        assertEquals(emptySet<String>(), third.state.value.newKeys)
        third.stopFollowing()
        advanceUntilIdle()
        assertEquals(emptySet<RestaurantArea>(), store.follows.value.areas)
    }

    @Test
    fun `a failure says so, and a failed refresh keeps the list`() = runTest(dispatcher) {
        coEvery { remote.fetchLedger() } throws IOException("offline")
        val vm = vm()
        advanceUntilIdle()
        assertEquals(LedgerLoad.Failed, vm.state.value.load)

        coEvery { remote.fetchLedger() } returns listOf(ankeny)
        vm.refresh()
        assertEquals(LedgerLoad.Loading, vm.state.value.load)
        advanceUntilIdle()
        assertEquals(listOf("a"), vm.ids())

        coEvery { remote.fetchLedger() } throws IOException("offline")
        vm.refresh()
        advanceUntilIdle()
        assertEquals(listOf("a"), vm.ids())
        assertTrue(vm.state.value.isStale)
        assertFalse(vm.state.value.isRefreshing)
    }

    @Test
    fun `the Dining row shares the list's request and hides while the server has no ledger`() = runTest(dispatcher) {
        val row = LedgerSummaryViewModel(repository, store).also { it.clock = { time } }
        backgroundScope.launch { row.summary.collect {} }
        assertEquals(LEDGER_BLURB, row.summary.value)
        row.load()
        advanceUntilIdle()
        assertEquals("1 opening and 1 closure recorded in the last 30 days", row.summary.value)
        vm()
        advanceUntilIdle()
        coVerify(exactly = 1) { remote.fetchLedger() }

        time = time.plusSeconds(3600)
        coEvery { remote.fetchLedger() } returns null
        row.load()
        advanceUntilIdle()
        assertNull(row.summary.value)
        val screen = vm()
        advanceUntilIdle()
        assertEquals(LedgerLoad.Missing, screen.state.value.load)
    }

    @Test
    fun `offline, the Dining row stays and claims no count`() = runTest(dispatcher) {
        coEvery { remote.fetchLedger() } throws IOException("offline")
        val row = LedgerSummaryViewModel(repository, store)
        backgroundScope.launch { row.summary.collect {} }
        row.load()
        advanceUntilIdle()
        assertEquals(LEDGER_BLURB, row.summary.value)
    }
}

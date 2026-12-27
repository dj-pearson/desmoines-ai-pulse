package com.desmoines.aipulse.ui.screens.favorites

import com.desmoines.aipulse.data.model.Restaurant
import com.desmoines.aipulse.data.model.SubscriptionTier
import com.desmoines.aipulse.data.remote.BillingService
import com.desmoines.aipulse.data.repository.AuthRepository
import com.desmoines.aipulse.data.repository.FavoritesRepository
import com.desmoines.aipulse.data.repository.FavoritesState
import com.desmoines.aipulse.util.LocalNotificationService
import com.desmoines.aipulse.util.NetworkMonitor
import com.desmoines.aipulse.util.ReminderSync
import io.mockk.coEvery
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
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

/** The Saved tab keeps up with hearts tapped elsewhere, without a pull to refresh. */
@OptIn(ExperimentalCoroutinesApi::class)
class FavoritesViewModelTest {

    private val dispatcher = StandardTestDispatcher()
    private val savedIds = MutableStateFlow(setOf("r1"))
    private val repository = mockk<FavoritesRepository>()
    private val auth = mockk<AuthRepository>()

    @BeforeEach
    fun setup() {
        Dispatchers.setMain(dispatcher)
        every { repository.restaurantFavoriteIds } returns savedIds
        coEvery { repository.loadFavorites(any()) } coAnswers {
            Result.success(FavoritesState(emptySet(), savedIds.value))
        }
        coEvery { repository.fetchFavoriteEvents(any()) } returns Result.success(emptyList())
        coEvery { repository.fetchFavoriteRestaurants(any()) } coAnswers {
            Result.success(firstArg<Set<String>>().sorted().map { Restaurant(id = it, name = it) })
        }
        every { auth.currentUserId } returns "me"
    }

    @AfterEach
    fun tearDown() = Dispatchers.resetMain()

    private fun vm(): FavoritesViewModel {
        val network = mockk<NetworkMonitor>()
        every { network.isConnected } returns MutableStateFlow(true)
        val billing = mockk<BillingService>()
        every { billing.currentTier } returns MutableStateFlow(SubscriptionTier.FREE)
        val notifications = mockk<LocalNotificationService>()
        every { notifications.getScheduledEventIds() } returns emptySet()
        val reminders = mockk<ReminderSync> { coEvery { check(any()) } returns emptyList() }
        return FavoritesViewModel(repository, auth, network, billing, notifications, reminders)
    }

    private fun FavoritesViewModel.ids() = uiState.value.favoriteRestaurants.map { it.id }

    @Test
    fun `a restaurant saved or removed on the Dining list changes the loaded Saved tab`() = runTest(dispatcher) {
        val vm = vm()
        backgroundScope.launch { vm.uiState.collect {} }
        vm.loadFavorites()
        advanceUntilIdle()
        assertEquals(listOf("r1"), vm.ids())

        savedIds.value = setOf("r1", "r2")
        advanceUntilIdle()
        assertEquals(listOf("r1", "r2"), vm.ids())

        savedIds.value = setOf("r2")
        advanceUntilIdle()
        assertEquals(listOf("r2"), vm.ids())
    }

    @Test
    fun `signing in after opening the tab signed out loads the list`() = runTest(dispatcher) {
        every { auth.currentUserId } returns null
        val vm = vm()
        backgroundScope.launch { vm.uiState.collect {} }
        vm.loadFavorites()
        advanceUntilIdle()
        assertFalse(vm.uiState.value.isAuthenticated)

        every { auth.currentUserId } returns "me"
        vm.loadFavorites()
        advanceUntilIdle()
        assertTrue(vm.uiState.value.isAuthenticated)
        assertEquals(listOf("r1"), vm.ids())
    }
}

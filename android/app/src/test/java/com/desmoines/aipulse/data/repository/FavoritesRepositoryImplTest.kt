package com.desmoines.aipulse.data.repository

import android.content.Context
import android.content.SharedPreferences
import com.desmoines.aipulse.data.model.SubscriptionTier
import com.desmoines.aipulse.data.remote.FavoritesException
import com.desmoines.aipulse.data.remote.FavoritesRemoteDataSource
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.params.ParameterizedTest
import org.junit.jupiter.params.provider.EnumSource

@OptIn(ExperimentalCoroutinesApi::class)
class FavoritesRepositoryImplTest {

    private val remote = mockk<FavoritesRemoteDataSource>(relaxed = true)
    private val context = mockk<Context>(relaxed = true)
    private val repository = FavoritesRepositoryImpl(remote, context)

    private val userId = "u1"
    private val eventId = "e1"

    @Test
    fun `ten concurrent favorite taps produce exactly one remote write`() = runTest {
        // A suspension point inside the remote write forces the coroutines to
        // interleave, so only the per-item Mutex + authoritative-state guard can
        // keep this from double-writing.
        coEvery { remote.addEventFavorite(userId, eventId) } coAnswers { delay(10) }

        repeat(10) {
            launch { repository.toggleEventFavorite(userId, eventId, currentIds = emptySet(), tier = SubscriptionTier.FREE) }
        }
        advanceUntilIdle()

        coVerify(exactly = 1) { remote.addEventFavorite(userId, eventId) }
        assertTrue(repository.isEventFavorited(eventId))
    }

    @Test
    fun `redundant remove taps collapse to one remote delete`() = runTest {
        // Favorite first, then fire ten concurrent un-favorite taps.
        repository.toggleEventFavorite(userId, eventId, currentIds = emptySet(), tier = SubscriptionTier.FREE)
        coEvery { remote.removeEventFavorite(userId, eventId) } coAnswers { delay(10) }

        repeat(10) {
            launch { repository.toggleEventFavorite(userId, eventId, currentIds = setOf(eventId), tier = SubscriptionTier.FREE) }
        }
        advanceUntilIdle()

        coVerify(exactly = 1) { remote.removeEventFavorite(userId, eventId) }
        assertFalse(repository.isEventFavorited(eventId))
    }

    @Test
    fun `a single toggle adds then a single toggle removes`() = runTest {
        val added = repository.toggleEventFavorite(userId, eventId, currentIds = emptySet(), tier = SubscriptionTier.FREE).getOrThrow()
        assertTrue(added)
        assertTrue(repository.isEventFavorited(eventId))

        val removed = repository.toggleEventFavorite(userId, eventId, currentIds = setOf(eventId), tier = SubscriptionTier.FREE).getOrThrow()
        assertFalse(removed)
        assertFalse(repository.isEventFavorited(eventId))
    }

    @Test
    fun `remote add failure rolls back the optimistic local state`() = runTest {
        coEvery { remote.addEventFavorite(userId, eventId) } throws RuntimeException("network down")

        val result = repository.toggleEventFavorite(userId, eventId, currentIds = emptySet(), tier = SubscriptionTier.FREE)

        assertTrue(result.isFailure)
        assertFalse(repository.isEventFavorited(eventId))
    }

    @Test
    fun `remote remove failure rolls back to favorited`() = runTest {
        repository.toggleEventFavorite(userId, eventId, currentIds = emptySet(), tier = SubscriptionTier.FREE)
        coEvery { remote.removeEventFavorite(userId, eventId) } throws RuntimeException("network down")

        val result = repository.toggleEventFavorite(userId, eventId, currentIds = setOf(eventId), tier = SubscriptionTier.FREE)

        assertTrue(result.isFailure)
        assertTrue(repository.isEventFavorited(eventId))
    }

    @Test
    fun `free tier stops at three saves`() = runTest {
        var saved = emptySet<String>()
        repeat(3) { i ->
            repository.toggleEventFavorite("u1", "e$i", currentIds = saved, tier = SubscriptionTier.FREE)
            saved = saved + "e$i"
        }

        val fourth = repository.toggleEventFavorite("u1", "e3", currentIds = saved, tier = SubscriptionTier.FREE)

        assertTrue(fourth.isFailure)
        assertTrue(fourth.exceptionOrNull() is FavoritesException.LimitReached)
    }

    @ParameterizedTest
    @EnumSource(value = SubscriptionTier::class, names = ["INSIDER", "VIP"])
    fun `paid tiers save past the free limit`(tier: SubscriptionTier) = runTest {
        // The limit was read as SubscriptionTier.FREE.maxFavorites regardless of
        // who was asking, so an Insider or VIP subscriber was cut off at three
        // saves while the paywall advertised "Unlimited favorites".
        var saved = emptySet<String>()
        repeat(10) { i ->
            val result = repository.toggleEventFavorite("u1", "e$i", currentIds = saved, tier = tier)
            assertTrue(result.isSuccess, "save #${i + 1} was rejected for $tier")
            saved = saved + "e$i"
        }

        assertEquals(10, saved.size)
    }

    // region Restaurants

    private suspend fun toggleRestaurant(id: String, tier: SubscriptionTier = SubscriptionTier.FREE) =
        repository.toggleRestaurantFavorite(userId, id, repository.restaurantFavoriteIds.value, tier)

    @Test
    fun `a restaurant save the server refused is undone and reported`() = runTest {
        // It used to be kept on the phone and called saved, then vanish on the next load.
        coEvery { remote.addRestaurantFavorite(userId, "r1") } throws RuntimeException("https://host/rest timed out")
        val result = toggleRestaurant("r1")
        assertEquals(FavoritesException.NotSaved(wasAdding = true), result.exceptionOrNull())
        assertEquals("Couldn't save that restaurant. Try again.", result.exceptionOrNull()!!.message)
        assertEquals(emptySet<String>(), repository.restaurantFavoriteIds.value)
    }

    @Test
    fun `a restaurant remove that failed leaves it saved`() = runTest {
        toggleRestaurant("r1")
        coEvery { remote.removeRestaurantFavorite(userId, "r1") } throws RuntimeException("offline")
        assertEquals(FavoritesException.NotSaved(wasAdding = false), toggleRestaurant("r1").exceptionOrNull())
        assertEquals(setOf("r1"), repository.restaurantFavoriteIds.value)
    }

    @Test
    fun `restaurants stop at the free limit too, and the server's refusal reads the same`() = runTest {
        repeat(3) { assertTrue(toggleRestaurant("r$it").isSuccess) }
        assertEquals(FavoritesException.LimitReached(3), toggleRestaurant("r3").exceptionOrNull())
        coVerify(exactly = 0) { remote.addRestaurantFavorite(userId, "r3") }

        toggleRestaurant("r0")
        coEvery { remote.addRestaurantFavorite(userId, "r9") } throws FavoritesException.ServerLimitReached
        assertEquals(FavoritesException.LimitReached(3), toggleRestaurant("r9").exceptionOrNull())
        assertEquals(setOf("r1", "r2"), repository.restaurantFavoriteIds.value)
    }

    @Test
    fun `leaving the screen mid-save still saves`() = runTest {
        var written = false
        coEvery { remote.addRestaurantFavorite(userId, "r1") } coAnswers { delay(10); written = true }
        val tap = launch { toggleRestaurant("r1") }
        runCurrent()
        tap.cancel()
        advanceUntilIdle()
        assertTrue(written)
        assertEquals(setOf("r1"), repository.restaurantFavoriteIds.value)
    }

    @Test
    fun `a failed load keeps the hearts already filled`() = runTest {
        toggleRestaurant("r1")
        repository.toggleEventFavorite(userId, eventId, emptySet(), SubscriptionTier.FREE)
        coEvery { remote.loadRestaurantFavoriteIds(userId) } throws RuntimeException("offline")
        coEvery { remote.loadEventFavoriteIds(userId) } throws RuntimeException("offline")
        repository.loadFavorites(userId)
        assertEquals(setOf("r1"), repository.restaurantFavoriteIds.value)
        assertTrue(repository.isEventFavorited(eventId))
    }

    @Test
    fun `a tap while the saved list is loading survives the answer`() = runTest {
        coEvery { remote.loadRestaurantFavoriteIds(userId) } coAnswers { delay(100); setOf("r1") }
        launch { repository.loadFavorites(userId) }
        runCurrent()
        toggleRestaurant("r2")
        advanceUntilIdle()
        assertEquals(setOf("r1", "r2"), repository.restaurantFavoriteIds.value)
    }

    @Test
    fun `saves an older build kept on the phone are uploaded once`() = runTest {
        var stored: Set<String> = setOf("old", "known", "stuck")
        val editor = mockk<SharedPreferences.Editor>(relaxed = true)
        every { editor.putStringSet(any(), any()) } answers { stored = secondArg(); editor }
        val prefs = mockk<SharedPreferences> {
            every { getStringSet(any(), any()) } answers { stored }
            every { edit() } returns editor
        }
        every { context.getSharedPreferences(any(), any()) } returns prefs
        coEvery { remote.loadRestaurantFavoriteIds(userId) } returns setOf("known")
        coEvery { remote.addRestaurantFavorite(userId, "stuck") } throws RuntimeException("offline")

        repository.loadFavorites(userId)

        assertEquals(setOf("old", "known", "stuck"), repository.restaurantFavoriteIds.value)
        coVerify(exactly = 1) { remote.addRestaurantFavorite(userId, "old") }
        coVerify(exactly = 0) { remote.addRestaurantFavorite(userId, "known") }
        assertEquals(setOf("stuck"), stored)
    }

    // endregion
}

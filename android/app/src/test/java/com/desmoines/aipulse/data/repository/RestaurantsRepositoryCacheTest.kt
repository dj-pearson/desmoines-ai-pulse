package com.desmoines.aipulse.data.repository

import com.desmoines.aipulse.data.local.FakeRestaurantCache
import com.desmoines.aipulse.data.model.LatLng
import com.desmoines.aipulse.data.model.Restaurant
import com.desmoines.aipulse.data.model.RestaurantArea
import com.desmoines.aipulse.data.model.RestaurantDiet
import com.desmoines.aipulse.data.model.RestaurantSortOption
import com.desmoines.aipulse.data.remote.EntityNotFoundException
import com.desmoines.aipulse.data.remote.RestaurantsQuery
import com.desmoines.aipulse.data.remote.RestaurantsRemoteDataSource
import com.desmoines.aipulse.data.remote.RestaurantsResponse
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.mockk
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.IOException

/** The Dining cache end to end: real CacheManager, in-memory tables, mocked server. */
class RestaurantsRepositoryCacheTest {

    private val cache = FakeRestaurantCache()
    private val remote = mockk<RestaurantsRemoteDataSource>()
    private val repository = RestaurantsRepositoryImpl(remote, cache.manager)

    private val id = "00000000-0000-4000-8000-000000000001"
    private val narrow = Restaurant(id = id, name = "Harbinger", slug = "harbinger")
    private val full = narrow.copy(phone = "515-555-0100", website = "https://example.com")

    private fun places(range: IntRange) = range.map { Restaurant(id = "r$it", name = "Place $it") }
    private val page1 = RestaurantsQuery(limit = 30, offset = 0, rotationSeed = 1)
    private val page2 = page1.copy(offset = 30)

    @Test
    fun `a cached first page still says there is a second, and keeps its order`() = runTest {
        val shuffled = places(1..30).reversed()
        coEvery { remote.fetchRestaurants(page1) } returns RestaurantsResponse(shuffled, 45, true)
        coEvery { remote.fetchRestaurants(page2) } returns RestaurantsResponse(places(31..45), 45, false)

        repository.fetchRestaurants(page1)
        val cached = repository.fetchRestaurants(page1).getOrThrow()

        assertTrue(cached.hasMore, "a cached page ended the list at 30")
        assertEquals(45, cached.totalCount)
        assertEquals(shuffled.map { it.id }, cached.restaurants.map { it.id })
        assertFalse(repository.fetchRestaurants(page2).getOrThrow().hasMore)
        assertFalse(repository.fetchRestaurants(page2).getOrThrow().hasMore)
        coVerify(exactly = 1) { remote.fetchRestaurants(page1) }
    }

    @Test
    fun `a forced refresh inside the TTL reaches the server`() = runTest {
        coEvery { remote.fetchRestaurants(page1) } returnsMany listOf(
            RestaurantsResponse(places(1..2), 2, false),
            RestaurantsResponse(places(3..4), 2, false),
        )
        repository.fetchRestaurants(page1)
        val refreshed = repository.fetchRestaurants(page1, forceRefresh = true).getOrThrow()
        assertEquals(listOf("r3", "r4"), refreshed.restaurants.map { it.id })
    }

    @Test
    fun `offline the saved page comes back marked as stale`() = runTest {
        coEvery { remote.fetchRestaurants(page1) } returns RestaurantsResponse(places(1..30), 45, true) andThenThrows
            IOException("offline")
        repository.fetchRestaurants(page1)
        cache.expireAll()
        val page = repository.fetchRestaurants(page1).getOrThrow()
        assertTrue(page.isStale)
        assertTrue(page.hasMore)
    }

    @Test
    fun `a nearby load leaves the Dining page intact`() = runTest {
        coEvery { remote.fetchRestaurants(page1) } returns RestaurantsResponse(places(1..30), 30, false)
        coEvery { remote.fetchNearbyRestaurants(any(), any(), any(), any()) } returns places(1..10)
        repository.fetchRestaurants(page1)
        repository.fetchNearbyRestaurants(41.6, -93.6)
        assertEquals(30, repository.cachedRestaurants(page1)!!.restaurants.size)
    }

    @Test
    fun `a narrow row from the map is a preview, and the page still asks the server`() = runTest {
        coEvery { remote.fetchNearbyRestaurants(any(), any(), any(), any()) } returns listOf(narrow)
        coEvery { remote.fetchRestaurant(id) } returns full
        repository.fetchNearbyRestaurants(41.6, -93.6)

        assertEquals(narrow, repository.cachedRestaurant(id))
        assertEquals("515-555-0100", repository.fetchRestaurant(id).getOrThrow().phone)
        assertEquals(full, repository.cachedRestaurant(id), "the full copy wins over the map's")
        repository.fetchRestaurant(id)
        coVerify(exactly = 1) { remote.fetchRestaurant(id) }
    }

    @Test
    fun `an expired full copy is never passed off as the server's answer`() = runTest {
        val newer = full.copy(phone = "515-555-0199")
        coEvery { remote.fetchRestaurant(id) } returns full andThen newer andThenThrows IOException("offline")
        repository.fetchRestaurant(id)
        cache.expireAll()
        assertEquals("515-555-0199", repository.fetchRestaurant(id).getOrThrow().phone)
        cache.expireAll()
        assertTrue(repository.fetchRestaurant(id).exceptionOrNull() is IOException)
        assertEquals("515-555-0199", repository.cachedRestaurant(id)?.phone)
    }

    @Test
    fun `offline a shared slug finds the copy saved under its id`() = runTest {
        coEvery { remote.fetchRestaurant(id) } returns full
        coEvery { remote.fetchRestaurant("harbinger") } throws IOException("offline")
        repository.fetchRestaurant(id)
        assertTrue(repository.fetchRestaurant("harbinger").isFailure)
        assertEquals(full, repository.cachedRestaurant("harbinger"))
        assertNull(repository.cachedRestaurant("harb"))
    }

    @Test
    fun `a row the server says is gone is not replaced by a saved copy`() = runTest {
        coEvery { remote.fetchNearbyRestaurants(any(), any(), any(), any()) } returns listOf(narrow)
        coEvery { remote.fetchRestaurant(id) } throws EntityNotFoundException("gone")
        repository.fetchNearbyRestaurants(41.6, -93.6)
        assertTrue(repository.fetchRestaurant(id).exceptionOrNull() is EntityNotFoundException)
    }

    @Test
    fun `a nearest list is never saved`() = runTest {
        val query = page1.copy(sortBy = RestaurantSortOption.NEAREST, near = LatLng(41.6, -93.6))
        coEvery { remote.fetchRestaurants(query) } returns RestaurantsResponse(places(1..2), 2, false, nearestPool = 200)
        repository.fetchRestaurants(query)
        assertNull(repository.cachedRestaurants(query))
        repository.fetchRestaurants(query)
        coVerify(exactly = 2) { remote.fetchRestaurants(query) }
    }

    @Test
    fun `every filter gives its own cache key`() {
        val queries = listOf(
            page1,
            page2,
            page1.copy(rotationSeed = 2),
            page1.copy(searchText = "thai"),
            page1.copy(cuisines = listOf("thai")),
            page1.copy(locations = listOf("thai")),
            page1.copy(areas = setOf(RestaurantArea.ANKENY)),
            page1.copy(areas = setOf(RestaurantArea.CLIVE)),
            page1.copy(diets = setOf(RestaurantDiet.VEGAN)),
            page1.copy(minRating = 4.0),
            page1.copy(statuses = listOf("announced")),
            page1.copy(isFeatured = true),
            page1.copy(sortBy = RestaurantSortOption.RATING),
        )
        assertEquals(queries.size, queries.map(RestaurantsRepositoryImpl::listKey).toSet().size)
    }
}

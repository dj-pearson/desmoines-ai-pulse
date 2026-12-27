package com.desmoines.aipulse.data.repository

import com.desmoines.aipulse.data.local.CacheManager
import com.desmoines.aipulse.data.local.FakeCacheMetadataDao
import com.desmoines.aipulse.data.local.FakeEventDao
import com.desmoines.aipulse.data.model.Event
import com.desmoines.aipulse.data.remote.EntityNotFoundException
import com.desmoines.aipulse.data.remote.EventsQuery
import com.desmoines.aipulse.data.remote.EventsRemoteDataSource
import com.desmoines.aipulse.data.remote.EventsResponse
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.mockk
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** Lists survive their events being cached elsewhere, and a refresh reaches the server. */
class EventsRepositoryListCacheTest {

    private val metadataDao = FakeCacheMetadataDao()
    private val eventDao = FakeEventDao(metadataDao)
    private val remote = mockk<EventsRemoteDataSource>()
    private val repository = EventsRepositoryImpl(
        remote,
        CacheManager(
            eventDao = eventDao,
            restaurantDao = mockk(relaxed = true),
            attractionDao = mockk(relaxed = true),
            cacheMetadataDao = metadataDao,
            json = Json { ignoreUnknownKeys = true },
        ),
    )

    private fun event(id: String, title: String = "Event $id") =
        Event(id = id, title = title, date = "2026-11-01T19:00:00Z")

    // Ids out of alphabetical order, so only the stored position can restore them.
    private val list = listOf("c", "a", "d", "b").map { event(it) }
    private val query = EventsQuery(limit = 4)

    private suspend fun cacheTheList() {
        coEvery { remote.fetchEvents(query) } returns EventsResponse(list, totalCount = 9, hasMore = true)
        repository.fetchEvents(query).getOrThrow()
    }

    @Test
    fun `a list keeps an event that is then cached as featured, related and single`() = runTest {
        cacheTheList()
        coEvery { remote.fetchFeaturedEvents(any()) } returns listOf(event("a"))
        coEvery { remote.fetchRelatedEvents(any(), any(), any()) } returns listOf(event("d"))
        coEvery { remote.fetchEvent("b") } returns event("b")
        repository.fetchFeaturedEvents().getOrThrow()
        repository.fetchRelatedEvents("c", "Music").getOrThrow()
        metadataDao.expireAll()
        repository.fetchEvent("b").getOrThrow()
        // Fresh again, so the read below is answered from the cache.
        metadataDao.rows.replaceAll { _, row -> row.copy(cachedAt = System.currentTimeMillis()) }

        val again = repository.fetchEvents(query).getOrThrow()

        assertEquals(listOf("c", "a", "d", "b"), again.events.map { it.id })
        coVerify(exactly = 1) { remote.fetchEvents(any()) }
        coVerify(exactly = 1) { remote.fetchEvent("b") }
    }

    @Test
    fun `caching a key again drops the rows that left the list`() = runTest {
        cacheTheList()
        coEvery { remote.fetchEvents(query) } returns EventsResponse(list.take(2), totalCount = 2, hasMore = false)
        repository.fetchEvents(query, forceRefresh = true).getOrThrow()

        assertEquals(listOf("c", "a"), repository.fetchEvents(query).getOrThrow().events.map { it.id })
    }

    @Test
    fun `a kids list and a plain list do not answer for each other`() = runTest {
        cacheTheList()
        val kids = query.copy(kidsOnly = true)
        coEvery { remote.fetchEvents(kids) } returns EventsResponse(listOf(event("k")), totalCount = 1, hasMore = false)

        assertEquals(listOf("k"), repository.fetchEvents(kids).getOrThrow().events.map { it.id })
        assertEquals(4, repository.fetchEvents(query).getOrThrow().events.size)
    }

    @Test
    fun `forceRefresh asks the server while the cache is fresh, and caches the answer`() = runTest {
        cacheTheList()
        coEvery { remote.fetchEvents(query) } returns
            EventsResponse(listOf(event("a", "Renamed")), totalCount = 1, hasMore = false)

        val refreshed = repository.fetchEvents(query, forceRefresh = true).getOrThrow()
        assertEquals("Renamed", refreshed.events.single().title)
        assertEquals("Renamed", repository.fetchEvents(query).getOrThrow().events.single().title)
        coVerify(exactly = 2) { remote.fetchEvents(query) }
    }

    @Test
    fun `forceRefresh on featured asks the server while the cache is fresh`() = runTest {
        coEvery { remote.fetchFeaturedEvents(any()) } returns listOf(event("a"))
        repository.fetchFeaturedEvents().getOrThrow()
        repository.fetchFeaturedEvents().getOrThrow()
        coVerify(exactly = 1) { remote.fetchFeaturedEvents(any()) }
        repository.fetchFeaturedEvents(forceRefresh = true).getOrThrow()
        coVerify(exactly = 2) { remote.fetchFeaturedEvents(any()) }
    }

    @Test
    fun `a failed forceRefresh still answers with the stored rows`() = runTest {
        cacheTheList()
        metadataDao.expireAll()
        coEvery { remote.fetchEvents(query) } throws IllegalStateException("offline")

        val stale = repository.fetchEvents(query, forceRefresh = true).getOrThrow()

        assertEquals(listOf("c", "a", "d", "b"), stale.events.map { it.id })
        assertTrue(stale.hasMore)
    }

    @Test
    fun `an event the server says is gone does not come back from the stale cache`() = runTest {
        cacheTheList()
        metadataDao.expireAll()
        coEvery { remote.fetchEvent("a") } throws java.io.IOException("offline")
        assertEquals("a", repository.fetchEvent("a").getOrThrow().id)

        coEvery { remote.fetchEvent("a") } throws EntityNotFoundException("hidden")
        assertTrue(repository.fetchEvent("a").exceptionOrNull() is EntityNotFoundException)
    }
}

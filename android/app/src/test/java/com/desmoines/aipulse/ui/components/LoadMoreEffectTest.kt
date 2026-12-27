package com.desmoines.aipulse.ui.components

import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class LoadMoreEffectTest {

    @Test
    fun `asks once hasMore turns true with the end already in view`() {
        // The old effect kept the first value it saw, which is always false.
        assertFalse(shouldLoadMore(nearEnd = true, hasMore = false, isLoadingMore = false))
        assertTrue(shouldLoadMore(nearEnd = true, hasMore = true, isLoadingMore = false))
    }

    @Test
    fun `stays quiet while a page loads and asks again after it`() {
        assertFalse(shouldLoadMore(nearEnd = true, hasMore = true, isLoadingMore = true))
        assertTrue(shouldLoadMore(nearEnd = true, hasMore = true, isLoadingMore = false))
        assertFalse(shouldLoadMore(nearEnd = false, hasMore = true, isLoadingMore = false))
    }

    @Test
    fun `near the end is within five items of a laid-out list`() {
        assertFalse(isNearEnd(lastVisibleIndex = 0, totalItems = 0))
        assertFalse(isNearEnd(lastVisibleIndex = 34, totalItems = 40))
        assertTrue(isNearEnd(lastVisibleIndex = 35, totalItems = 40))
    }
}

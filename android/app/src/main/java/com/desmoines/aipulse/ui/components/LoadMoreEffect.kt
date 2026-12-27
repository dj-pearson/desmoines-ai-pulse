package com.desmoines.aipulse.ui.components

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.withFrameNanos

/** How many items from the end counts as near it. */
private const val LOAD_MORE_THRESHOLD = 5

internal fun isNearEnd(lastVisibleIndex: Int, totalItems: Int): Boolean =
    totalItems > 0 && lastVisibleIndex >= totalItems - LOAD_MORE_THRESHOLD

internal fun shouldLoadMore(nearEnd: Boolean, hasMore: Boolean, isLoadingMore: Boolean): Boolean =
    nearEnd && hasMore && !isLoadingMore

/**
 * Asks for the next page of a lazy list or grid. Keyed on all three flags, so
 * it reacts to [hasMore] turning true after the first load as well as to a
 * scroll, and asks again when a page leaves the end still in view.
 *
 * @param nearEnd reads the layout; build it with [isNearEnd]
 */
@Composable
fun LoadMoreEffect(
    nearEnd: () -> Boolean,
    hasMore: Boolean,
    isLoadingMore: Boolean,
    onLoadMore: () -> Unit,
) {
    val currentNearEnd by rememberUpdatedState(nearEnd)
    val currentOnLoadMore by rememberUpdatedState(onLoadMore)
    val near by remember { derivedStateOf { currentNearEnd() } }
    LaunchedEffect(near, hasMore, isLoadingMore) {
        if (!shouldLoadMore(near, hasMore, isLoadingMore)) return@LaunchedEffect
        // A page that has just arrived is laid out in this frame; look again
        // after it, or the old layout would ask for a page nobody has reached.
        withFrameNanos { }
        if (currentNearEnd()) currentOnLoadMore()
    }
}

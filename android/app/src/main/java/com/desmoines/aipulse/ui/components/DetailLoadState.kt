package com.desmoines.aipulse.ui.components

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.outlined.CloudOff
import androidx.compose.material.icons.outlined.SearchOff
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier

/**
 * What a detail page knows. A missing row and a failed request are different
 * answers: one offers a way on, the other a retry.
 */
sealed interface DetailLoadState<out T> {

    /** [preview] is a saved copy to show meanwhile. It may lack fields, so nothing may say they are missing. */
    data class Loading<T>(val preview: T? = null) : DetailLoadState<T>

    /** [isSavedCopy] when the server didn't answer and this came off the device. */
    data class Loaded<T>(val item: T, val isSavedCopy: Boolean = false) : DetailLoadState<T>

    data object NotFound : DetailLoadState<Nothing>
    data object Failed : DetailLoadState<Nothing>

    /** The row to draw, finished or not. */
    val itemOrPreview: T?
        get() = when (this) {
            is Loading -> preview
            is Loaded -> item
            NotFound, Failed -> null
        }
}

/** The words for a detail page that has no row to draw. */
data class DetailLoadCopy(
    val loading: String,
    val notFoundTitle: String,
    val notFoundMessage: String,
    val browseLabel: String,
    val failedTitle: String,
    val failedMessage: String = "Check your connection and try again.",
)

/** A detail page's frame: the top bar and Back in every state, and [content] once there is a row. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun <T : Any> DetailLoadScaffold(
    state: DetailLoadState<T>,
    copy: DetailLoadCopy,
    onNavigateBack: () -> Unit,
    onBrowse: () -> Unit,
    onRetry: () -> Unit,
    actions: @Composable RowScope.() -> Unit = {},
    content: @Composable (T) -> Unit,
) {
    val item = state.itemOrPreview
    Scaffold(
        topBar = {
            TopAppBar(
                title = { },
                navigationIcon = {
                    IconButton(onClick = onNavigateBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Go back")
                    }
                },
                actions = { if (item != null) actions() },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.surface),
            )
        },
    ) { padding ->
        Box(modifier = Modifier.fillMaxSize().padding(padding)) {
            when {
                item != null -> content(item)
                state is DetailLoadState.NotFound -> EmptyStateView(
                    icon = Icons.Outlined.SearchOff,
                    title = copy.notFoundTitle,
                    message = copy.notFoundMessage,
                    actionTitle = copy.browseLabel,
                    onAction = onBrowse,
                )
                state is DetailLoadState.Failed -> EmptyStateView(
                    icon = Icons.Outlined.CloudOff,
                    title = copy.failedTitle,
                    message = copy.failedMessage,
                    actionTitle = "Retry",
                    onAction = onRetry,
                )
                else -> LoadingView(message = copy.loading)
            }
        }
    }
}

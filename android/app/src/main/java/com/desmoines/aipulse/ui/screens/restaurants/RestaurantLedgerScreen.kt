package com.desmoines.aipulse.ui.screens.restaurants

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.outlined.CloudOff
import androidx.compose.material.icons.outlined.Restaurant
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import com.desmoines.aipulse.data.model.LedgerEntry
import com.desmoines.aipulse.data.model.LedgerKind
import com.desmoines.aipulse.data.model.RestaurantArea
import com.desmoines.aipulse.data.model.RestaurantStatusText
import com.desmoines.aipulse.ui.components.EmptyStateView
import com.desmoines.aipulse.ui.components.LoadingView
import com.desmoines.aipulse.ui.screens.restaurantdetail.StatusDot
import com.desmoines.aipulse.ui.theme.DesMoinesInsiderTheme
import java.time.LocalDate

data class RestaurantLedgerActions(
    val onNavigateBack: () -> Unit = {},
    val onOpenRestaurant: (String) -> Unit = {},
    val onOpenSource: (String) -> Unit = {},
    val onKind: (LedgerKind?) -> Unit = {},
    val onToggleArea: (RestaurantArea) -> Unit = {},
    val onClearFilters: () -> Unit = {},
    val onFollow: () -> Unit = {},
    val onStopFollowing: () -> Unit = {},
    val onRefresh: () -> Unit = {},
)

/** What opened, what closed and what is coming, each with its date and source. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun RestaurantLedgerScreen(state: RestaurantLedgerState, actions: RestaurantLedgerActions) {
    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("Openings and closings") },
                navigationIcon = {
                    IconButton(onClick = actions.onNavigateBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Go back")
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.surface),
            )
        },
    ) { padding ->
        val body = Modifier.fillMaxSize().padding(padding)
        when (state.load) {
            LedgerLoad.Loading -> LoadingView(modifier = body, message = "Loading openings and closings...")
            LedgerLoad.Failed -> EmptyStateView(
                icon = Icons.Outlined.CloudOff,
                title = "Couldn't load this list",
                message = "Check your connection and try again.",
                actionTitle = "Try again",
                onAction = actions.onRefresh,
                modifier = body,
            )
            LedgerLoad.Missing -> EmptyStateView(
                icon = Icons.Outlined.Restaurant,
                title = "Not available yet",
                message = "This list isn't ready. Please check back later.",
                modifier = body,
            )
            is LedgerLoad.Ready -> PullToRefreshBox(
                isRefreshing = state.isRefreshing,
                onRefresh = actions.onRefresh,
                modifier = body,
            ) {
                LazyColumn(contentPadding = PaddingValues(bottom = 24.dp), modifier = Modifier.fillMaxSize()) {
                    ledgerItems(state, actions)
                }
            }
        }
    }
}

private fun LazyListScope.ledgerItems(state: RestaurantLedgerState, actions: RestaurantLedgerActions) {
    item(key = "kinds") {
        LazyRow(
            contentPadding = PaddingValues(horizontal = 16.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            item { DiningChip("All", selected = state.kind == null, spoken = "Everything") { actions.onKind(null) } }
            items(LedgerKind.entries.toList()) { kind ->
                DiningChip(kind.label, selected = state.kind == kind) { actions.onKind(kind) }
            }
        }
    }
    item(key = "areas") {
        // Followed areas come first, so they are never scrolled out of sight.
        val areas = RestaurantArea.entries.sortedBy { it !in state.followed }
        LazyRow(
            contentPadding = PaddingValues(horizontal = 16.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            items(areas) { area ->
                DiningChip(area.label, selected = area in state.areas) { actions.onToggleArea(area) }
            }
        }
    }
    item(key = "follow") { FollowRow(state, actions) }
    if (state.isStale) {
        item(key = "stale") {
            Row(
                modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    "Couldn't update. This is the list from before.",
                    style = MaterialTheme.typography.bodyMedium,
                    modifier = Modifier.weight(1f).semantics { liveRegion = LiveRegionMode.Polite },
                )
                TextButton(onClick = actions.onRefresh) { Text("Retry", color = MaterialTheme.colorScheme.onSurface) }
            }
        }
    }
    val entries = state.entries
    if (entries.isEmpty()) {
        item(key = "empty") {
            EmptyStateView(
                icon = Icons.Outlined.Restaurant,
                title = "Nothing listed",
                message = if (state.isFiltered) {
                    "We have no dated openings or closings that match. Try another area or show everything."
                } else {
                    "We have no dated openings or closings from the past year."
                },
                actionTitle = "Show everything".takeIf { state.isFiltered },
                onAction = actions.onClearFilters,
                modifier = Modifier.padding(top = 24.dp),
            )
        }
        return
    }
    item(key = "count") {
        Column(
            modifier = Modifier.padding(horizontal = 16.dp).padding(bottom = 8.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Text(
                state.countText,
                style = MaterialTheme.typography.titleSmall,
                modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            )
            if (entries.any { it.kind == LedgerKind.CLOSED }) {
                Text(
                    "A closed place's date is the day it was marked closed. Its last day may have been earlier.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
    items(entries, key = { it.key }) { entry ->
        HorizontalDivider()
        LedgerRow(entry, state.today, isNew = entry.key in state.newKeys, actions)
    }
}

/** Following is a setting on this phone, and the words under it say so. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun FollowRow(state: RestaurantLedgerState, actions: RestaurantLedgerActions) {
    Column(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.Center) {
            if (state.areas.isNotEmpty() && !state.isFollowingSelection) {
                OutlinedButton(onClick = actions.onFollow, modifier = Modifier.heightIn(min = 48.dp)) {
                    Text("Follow ${state.areasLabel}", color = MaterialTheme.colorScheme.onSurface)
                }
            }
            if (state.followed.isNotEmpty()) {
                TextButton(onClick = actions.onStopFollowing, modifier = Modifier.heightIn(min = 48.dp)) {
                    Text("Stop following", color = MaterialTheme.colorScheme.onSurface)
                }
            }
        }
        val names = state.followed.sorted().joinToString(", ") { it.label }
        Text(
            when {
                state.followed.isNotEmpty() ->
                    "Following $names. The Dining tab says when something new is listed there. Kept on this phone."
                state.areas.isEmpty() -> "Pick an area to see and follow what changes there."
                else -> "The Dining tab will say when something new is listed there. Kept on this phone, with no alerts."
            },
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
        )
    }
}

@Composable
private fun LedgerRow(entry: LedgerEntry, today: LocalDate, isNew: Boolean, actions: RestaurantLedgerActions) {
    val open: (() -> Unit)? = entry.restaurantId?.let { id -> { actions.onOpenRestaurant(id) } }
    val label = entry.spokenLabel(today, isNew)
    Column(modifier = Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .then(if (open != null) Modifier.clickable(onClick = open) else Modifier)
                .clearAndSetSemantics {
                    contentDescription = label
                    if (open != null) {
                        role = Role.Button
                        onClick { open(); true }
                    }
                }
                .padding(start = 16.dp, end = 16.dp, top = 12.dp, bottom = if (entry.sourceText == null) 12.dp else 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(entry.name, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                val about = listOfNotNull(entry.cuisine?.takeIf { it.isNotBlank() }, entry.place).joinToString(", ")
                if (about.isNotEmpty()) SmallLine(about)
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    StatusDot(entry.tone)
                    Text(
                        entry.dateText(today) + if (isNew) " (new)" else "",
                        style = MaterialTheme.typography.bodySmall,
                        fontWeight = FontWeight.Medium,
                    )
                }
            }
            if (open != null) {
                Icon(
                    Icons.AutoMirrored.Filled.KeyboardArrowRight,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        entry.sourceText?.let { source -> SourceLine(source, entry, actions) }
    }
}

@Composable
private fun SourceLine(source: String, entry: LedgerEntry, actions: RestaurantLedgerActions) {
    val link = entry.sourceLink
    if (link == null) {
        SmallLine("Source: $source", Modifier.padding(start = 16.dp, end = 16.dp, bottom = 12.dp))
        return
    }
    TextButton(
        onClick = { actions.onOpenSource(link) },
        contentPadding = PaddingValues(horizontal = 16.dp),
        modifier = Modifier.heightIn(min = 48.dp).semantics { contentDescription = "Source for ${entry.name}: $source" },
    ) {
        Text(
            "Source: $source",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurface,
            textDecoration = TextDecoration.Underline,
        )
    }
}

@Composable
private fun SmallLine(text: String, modifier: Modifier = Modifier) = Text(
    text,
    style = MaterialTheme.typography.bodySmall,
    color = MaterialTheme.colorScheme.onSurfaceVariant,
    modifier = modifier,
)

private val LedgerEntry.tone: RestaurantStatusText.Tone
    get() = when (kind) {
        LedgerKind.OPENED -> RestaurantStatusText.Tone.OPEN
        LedgerKind.CLOSED -> RestaurantStatusText.Tone.CLOSED
        else -> RestaurantStatusText.Tone.NEUTRAL
    }

/** The way in from the Dining list. */
@Composable
internal fun LedgerLinkRow(summary: String, onClick: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(role = Role.Button, onClick = onClick)
            .heightIn(min = 56.dp)
            .padding(vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text("Openings and closings", style = MaterialTheme.typography.titleSmall)
            SmallLine(summary)
        }
        Icon(
            Icons.AutoMirrored.Filled.KeyboardArrowRight,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

@Preview(showBackground = true)
@Composable
private fun RestaurantLedgerScreenPreview() {
    DesMoinesInsiderTheme {
        RestaurantLedgerScreen(
            state = RestaurantLedgerState(
                load = LedgerLoad.Ready(
                    listOf(
                        LedgerEntry(
                            "a", "opened", restaurantId = "a", name = "Corner Table", cuisine = "Italian", city = "Ankeny",
                            eventDate = "2026-12-03", dateBasis = "google_open", sourceUrl = "https://maps.google.com/x",
                        ),
                        LedgerEntry(
                            "b", "closed", restaurantId = "b", name = "The Old Grill", city = "Clive",
                            eventDate = "2026-11-20", dateBasis = "marked_closed",
                        ),
                    ),
                ),
                areas = setOf(RestaurantArea.ANKENY, RestaurantArea.CLIVE),
                today = LocalDate.of(2026, 12, 20),
            ),
            actions = RestaurantLedgerActions(),
        )
    }
}

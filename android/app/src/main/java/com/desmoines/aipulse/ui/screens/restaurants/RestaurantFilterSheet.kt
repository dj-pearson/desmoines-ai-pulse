package com.desmoines.aipulse.ui.screens.restaurants

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.desmoines.aipulse.data.model.PriceRange
import com.desmoines.aipulse.data.model.RestaurantArea
import com.desmoines.aipulse.data.model.RestaurantDiet
import com.desmoines.aipulse.ui.theme.LocalBackdropBlurState

/** Filter sheet for restaurants. Every change applies at once; Done only closes it. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun RestaurantFilterSheet(
    filters: RestaurantFilters,
    cuisines: CuisinesState,
    onFiltersChanged: (RestaurantFilters) -> Unit,
    onRetryCuisines: () -> Unit,
    onClearFilters: () -> Unit,
    onDismiss: () -> Unit,
) {
    // Flag backdrop blur scope so MainNavHost picks up a real RenderEffect
    // blur on Android 12+ while the filter sheet is presented.
    val backdrop = LocalBackdropBlurState.current
    DisposableEffect(Unit) {
        backdrop.isBlurred = true
        onDispose { backdrop.isBlurred = false }
    }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = MaterialTheme.colorScheme.surface,
        scrimColor = Color.Black.copy(alpha = 0.45f),
    ) {
        Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                TextButton(onClick = onClearFilters) { Text("Clear", color = MaterialTheme.colorScheme.onSurface) }
                Text(
                    "Filters",
                    style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                    modifier = Modifier.semantics { heading() },
                )
                TextButton(onClick = onDismiss) {
                    Text("Done", fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurface)
                }
            }
            Column(
                modifier = Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(bottom = 24.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                FilterGroup("Openings") {
                    DiningChip("New & coming soon", filters.newOpenings) {
                        onFiltersChanged(filters.copy(newOpenings = !filters.newOpenings))
                    }
                }
                FilterGroup("Area") {
                    RestaurantArea.entries.forEach { area ->
                        DiningChip(area.label, area in filters.areas) {
                            onFiltersChanged(filters.copy(areas = filters.areas.toggle(area)))
                        }
                    }
                }
                FilterGroup("Diet", note = "Matches words in a listing. It doesn't verify a menu or a kitchen, so ask before you order.") {
                    RestaurantDiet.entries.forEach { diet ->
                        DiningChip(diet.label, diet in filters.diets) {
                            onFiltersChanged(filters.copy(diets = filters.diets.toggle(diet)))
                        }
                    }
                }
                FilterGroup("Rating") {
                    DiningChip("Any", filters.minRating == null) { onFiltersChanged(filters.copy(minRating = null)) }
                    RestaurantFilters.RATINGS.forEach { rating ->
                        DiningChip(RestaurantFilters.ratingLabel(rating), filters.minRating == rating) {
                            onFiltersChanged(filters.copy(minRating = rating))
                        }
                    }
                }
                FilterGroup("Price") {
                    PriceRange.entries.forEach { range ->
                        DiningChip(range.symbol, range.symbol in filters.priceRanges, spoken = spokenPrice(range.symbol)) {
                            onFiltersChanged(filters.copy(priceRanges = filters.priceRanges.toggle(range.symbol)))
                        }
                    }
                }
                CuisineGroup(filters, cuisines, onFiltersChanged, onRetryCuisines)
            }
        }
    }
}

@Composable
private fun CuisineGroup(
    filters: RestaurantFilters,
    cuisines: CuisinesState,
    onFiltersChanged: (RestaurantFilters) -> Unit,
    onRetry: () -> Unit,
) {
    val note = when (cuisines) {
        CuisinesState.Loading -> "Loading cuisines..."
        CuisinesState.Failed -> "Couldn't load cuisines."
        is CuisinesState.Ready -> if (cuisines.cuisines.isEmpty()) "No cuisines are listed yet." else null
    }
    FilterGroup("Cuisine", note = note) {
        if (cuisines is CuisinesState.Failed) {
            TextButton(onClick = onRetry) { Text("Retry", color = MaterialTheme.colorScheme.onSurface) }
        }
        // A chosen cuisine stays removable even while the list can't load.
        val names = ((cuisines as? CuisinesState.Ready)?.cuisines.orEmpty() + filters.cuisines).distinct()
        names.forEach { cuisine ->
            DiningChip(cuisine, cuisine in filters.cuisines) {
                onFiltersChanged(filters.copy(cuisines = filters.cuisines.toggle(cuisine)))
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun FilterGroup(title: String, note: String? = null, chips: @Composable () -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(
            title,
            style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
            modifier = Modifier.semantics { heading() },
        )
        if (note != null) {
            Text(note, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) { chips() }
    }
}

/** The Dining tab's chip. Selected text is onPrimary, which the theme keeps readable on primary. */
@Composable
internal fun DiningChip(
    text: String,
    selected: Boolean,
    spoken: String? = null,
    leadingIcon: (@Composable () -> Unit)? = null,
    onClick: () -> Unit,
) {
    FilterChip(
        selected = selected,
        onClick = onClick,
        // The padding lets the chip grow with large text instead of touching its edges.
        label = { Text(text, style = MaterialTheme.typography.labelLarge, modifier = Modifier.padding(vertical = 4.dp)) },
        leadingIcon = leadingIcon,
        colors = FilterChipDefaults.filterChipColors(
            selectedContainerColor = MaterialTheme.colorScheme.primary,
            selectedLabelColor = MaterialTheme.colorScheme.onPrimary,
            selectedLeadingIconColor = MaterialTheme.colorScheme.onPrimary,
        ),
        modifier = if (spoken != null) Modifier.semantics { contentDescription = spoken } else Modifier,
    )
}

private fun spokenPrice(symbol: String): String =
    when (symbol) {
        "$" -> "Inexpensive"
        "$$" -> "Moderate"
        "$$$" -> "Expensive"
        else -> "Very expensive"
    }

private fun <T> Set<T>.toggle(value: T): Set<T> = if (value in this) this - value else this + value

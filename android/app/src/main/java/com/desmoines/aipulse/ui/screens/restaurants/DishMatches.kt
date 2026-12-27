package com.desmoines.aipulse.ui.screens.restaurants

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.desmoines.aipulse.data.model.DishMatch
import com.desmoines.aipulse.data.model.RestaurantStatusText
import java.time.Instant

/** Places whose captured menu lists the dish being searched for, above the restaurant results. */
@Composable
internal fun DishMatchesSection(
    matches: List<DishMatch>,
    now: Instant,
    onOpenRestaurant: (String) -> Unit,
) {
    Column(modifier = Modifier.fillMaxWidth()) {
        Text(
            "On menus we've captured",
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.SemiBold,
            modifier = Modifier.padding(bottom = 4.dp).semantics { heading() },
        )
        matches.forEach { match ->
            DishRow(match, now) { onOpenRestaurant(match.restaurantId) }
            HorizontalDivider()
        }
    }
}

@Composable
private fun DishRow(match: DishMatch, now: Instant, onOpen: () -> Unit) {
    val label = match.spokenLabel(now)
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onOpen)
            .clearAndSetSemantics {
                contentDescription = label
                role = Role.Button
                onClick { onOpen(); true }
            }
            .heightIn(min = 48.dp)
            .padding(vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(
                match.itemName,
                style = MaterialTheme.typography.bodyLarge,
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier.weight(1f),
            )
            match.priceText?.let { Text(it, style = MaterialTheme.typography.bodyLarge) }
        }
        Text(match.restaurant.name, style = MaterialTheme.typography.bodyMedium)
        val source = listOfNotNull(match.menuDateText, match.moreText).joinToString(", ")
        if (source.isNotEmpty()) {
            Text(source, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        RestaurantStatusText.card(match.restaurant, now)?.let { StatusLine(it) }
    }
}

@Composable
internal fun DishSearchFailed(onRetry: () -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(
            "Couldn't check menus for this dish.",
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.weight(1f),
        )
        TextButton(onClick = onRetry) { Text("Retry", color = MaterialTheme.colorScheme.onSurface) }
    }
}

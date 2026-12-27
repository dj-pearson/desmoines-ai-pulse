package com.desmoines.aipulse.ui.screens.eventdetail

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
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import com.desmoines.aipulse.data.model.LatLng
import com.desmoines.aipulse.data.model.Restaurant
import com.desmoines.aipulse.ui.theme.DesMoinesInsiderTheme
import com.desmoines.aipulse.util.DinnerBeforeShow
import com.desmoines.aipulse.util.DinnerPlan
import java.time.Instant

/** Up to three restaurants near the venue, open when dinner would start. Nothing without one. */
@Composable
internal fun EventDetailDinner(plan: DinnerPlan?, onOpenRestaurant: (String) -> Unit) {
    if (plan == null || plan.picks.isEmpty()) return
    Column(modifier = Modifier.padding(vertical = 8.dp)) {
        Text(
            text = "Dinner before the show",
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.Bold,
            modifier = Modifier
                .padding(horizontal = 16.dp)
                .semantics { heading() },
        )
        Text(
            text = DinnerBeforeShow.explanation(plan.slot),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier
                .padding(horizontal = 16.dp)
                .padding(top = 4.dp, bottom = 4.dp),
        )
        plan.picks.forEachIndexed { index, pick ->
            if (index > 0) HorizontalDivider(modifier = Modifier.padding(horizontal = 16.dp))
            DinnerRow(pick = pick, onClick = { onOpenRestaurant(pick.restaurant.id) })
        }
    }
}

@Composable
private fun DinnerRow(pick: DinnerBeforeShow.Pick, onClick: () -> Unit) {
    val restaurant = pick.restaurant
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(role = Role.Button, onClickLabel = "open restaurant", onClick = onClick)
            .heightIn(min = 48.dp)
            .padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = restaurant.name,
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.SemiBold,
            )
            val about = listOf(restaurant.cuisine, restaurant.priceRange).filterNot { it.isNullOrBlank() }
            if (about.isNotEmpty()) {
                Text(
                    text = about.joinToString(" - "),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        Text(
            text = DinnerBeforeShow.distanceLabel(pick.distanceMiles),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

@Preview(showBackground = true)
@Composable
private fun EventDetailDinnerPreview() {
    val start = Instant.parse("2026-09-25T00:30:00Z")
    DesMoinesInsiderTheme {
        EventDetailDinner(
            plan = DinnerPlan(
                slot = DinnerBeforeShow.Slot(LatLng(41.5875, -93.6235), start, start.minusSeconds(90 * 60)),
                picks = listOf(
                    DinnerBeforeShow.Pick(Restaurant.preview, 0.3),
                    DinnerBeforeShow.Pick(Restaurant.preview.copy(id = "2", name = "Proof", cuisine = null), 0.05),
                ),
            ),
            onOpenRestaurant = {},
        )
    }
}

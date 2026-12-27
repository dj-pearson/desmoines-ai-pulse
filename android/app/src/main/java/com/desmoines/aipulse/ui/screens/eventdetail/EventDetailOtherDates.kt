package com.desmoines.aipulse.ui.screens.eventdetail

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AssistChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import com.desmoines.aipulse.data.model.Event
import com.desmoines.aipulse.ui.theme.DesMoinesInsiderTheme
import com.desmoines.aipulse.util.EventTimeText

/** The same event on other days, each opening its own page. The feed folds these into one card. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun EventDetailOtherDates(
    dates: List<Event>,
    isPast: Boolean,
    onNavigateToEventDetail: (String) -> Unit,
) {
    if (dates.isEmpty()) return
    Column(modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) {
        Text(
            text = if (isPast) "Next dates" else "Other dates",
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.Bold,
            modifier = Modifier.semantics { heading() },
        )
        // A chip takes 48dp of height for touch by itself.
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            dates.forEach { date ->
                val label = EventTimeText.dateTimeText(date, "EEE, MMM d", "h:mm a", ", ") ?: return@forEach
                val spoken = EventTimeText.spokenDateTime(date, "EEEE, MMMM d") ?: label
                AssistChip(
                    onClick = { onNavigateToEventDetail(date.id) },
                    label = {
                        Text(text = label, modifier = Modifier.semantics { contentDescription = spoken })
                    },
                )
            }
        }
    }
}

@Preview(showBackground = true)
@Composable
private fun EventDetailOtherDatesPreview() {
    DesMoinesInsiderTheme {
        EventDetailOtherDates(dates = Event.previewList, isPast = false, onNavigateToEventDetail = {})
    }
}

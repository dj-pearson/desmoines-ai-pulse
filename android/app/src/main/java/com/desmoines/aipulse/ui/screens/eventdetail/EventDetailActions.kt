package com.desmoines.aipulse.ui.screens.eventdetail

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CalendarMonth
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.ConfirmationNumber
import androidx.compose.material.icons.filled.Link
import androidx.compose.material.icons.filled.Notifications
import androidx.compose.material.icons.filled.NotificationsNone
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonColors
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import com.desmoines.aipulse.data.model.Event
import com.desmoines.aipulse.ui.theme.BrandOrange
import com.desmoines.aipulse.ui.theme.DesMoinesInsiderTheme
import com.desmoines.aipulse.ui.theme.StatusSuccess
import com.desmoines.aipulse.util.EventOutboundLink
import com.desmoines.aipulse.util.rememberHapticPerformer

/** Two half-width buttons cut their labels short above this. */
private const val STACK_FONT_SCALE = 1.3f

/**
 * Tickets first when the link sells them, then calendar and reminder, then a
 * link that is only a listing, then the affiliate sentence. As on iOS.
 */
@Composable
internal fun EventDetailActions(
    event: Event,
    offersAddToCalendar: Boolean,
    calendarAdded: Boolean,
    isReminderSet: Boolean,
    showReminderButton: Boolean,
    onAddToCalendar: () -> Unit,
    onToggleReminder: () -> Unit,
    onOpenSourceUrl: (String) -> Unit,
) {
    val haptic = rememberHapticPerformer()
    val link = remember(event) { EventOutboundLink.of(event) }
    if (link == null && !offersAddToCalendar && !showReminderButton) return

    val primary = ButtonDefaults.buttonColors()
    val secondary = ButtonDefaults.buttonColors(
        containerColor = MaterialTheme.colorScheme.surfaceVariant,
        contentColor = MaterialTheme.colorScheme.onSurface,
    )

    Column(
        modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        if (link?.sellsTickets == true) {
            ActionButton(
                text = link.label,
                icon = Icons.Filled.ConfirmationNumber,
                colors = primary,
                onClick = { onOpenSourceUrl(link.url) },
                modifier = Modifier.fillMaxWidth(),
            )
        }

        // Free as it is on a Saved row. Not for a past row.
        val calendar: (@Composable (Modifier) -> Unit)? = if (offersAddToCalendar) {
            { modifier ->
                ActionButton(
                    text = if (calendarAdded) "Added" else "Add to Calendar",
                    icon = if (calendarAdded) Icons.Filled.CheckCircle else Icons.Filled.CalendarMonth,
                    colors = (if (link?.sellsTickets == true) secondary else primary)
                        .copy(disabledContainerColor = StatusSuccess, disabledContentColor = Color.White),
                    enabled = !calendarAdded,
                    onClick = {
                        haptic.medium()
                        onAddToCalendar()
                    },
                    modifier = modifier,
                )
            }
        } else {
            null
        }

        // Hidden once the event has started, unless a reminder is still set
        // and needs a way to be cancelled (matches iOS).
        val reminder: (@Composable (Modifier) -> Unit)? = if (showReminderButton) {
            { modifier ->
                val spoken = if (isReminderSet) "Cancel reminder for ${event.title}" else "Remind me about ${event.title}"
                ActionButton(
                    text = if (isReminderSet) "Reminder set" else "Remind Me",
                    icon = if (isReminderSet) Icons.Filled.Notifications else Icons.Filled.NotificationsNone,
                    colors = if (isReminderSet) {
                        ButtonDefaults.buttonColors(containerColor = BrandOrange, contentColor = Color.White)
                    } else {
                        secondary
                    },
                    onClick = {
                        haptic.medium()
                        onToggleReminder()
                    },
                    modifier = modifier.semantics { contentDescription = spoken },
                )
            }
        } else {
            null
        }

        val pair = listOfNotNull(calendar, reminder)
        if (pair.size == 2 && LocalDensity.current.fontScale < STACK_FONT_SCALE) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(IntrinsicSize.Min),
                horizontalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                pair.forEach { button ->
                    button(
                        Modifier
                            .weight(1f)
                            .fillMaxHeight()
                    )
                }
            }
        } else {
            pair.forEach { button -> button(Modifier.fillMaxWidth()) }
        }

        if (link != null && !link.sellsTickets) {
            ActionButton(
                text = link.label,
                icon = Icons.Filled.Link,
                colors = secondary,
                onClick = { onOpenSourceUrl(link.url) },
                modifier = Modifier.fillMaxWidth(),
            )
        }
        if (link?.isAffiliate == true) {
            Text(
                text = EventOutboundLink.AFFILIATE_DISCLOSURE,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun ActionButton(
    text: String,
    icon: ImageVector,
    colors: ButtonColors,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    Button(
        onClick = onClick,
        modifier = modifier.heightIn(min = 48.dp),
        enabled = enabled,
        shape = RoundedCornerShape(12.dp),
        colors = colors,
        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp),
    ) {
        Icon(imageVector = icon, contentDescription = null, modifier = Modifier.size(18.dp))
        Spacer(modifier = Modifier.width(6.dp))
        Text(
            text = text,
            style = MaterialTheme.typography.labelLarge,
            fontWeight = FontWeight.Medium,
            textAlign = TextAlign.Center,
            modifier = Modifier.weight(1f, fill = false),
        )
    }
}

@Preview(showBackground = true)
@Preview(showBackground = true, fontScale = 2f)
@Composable
private fun EventDetailActionsPreview() {
    DesMoinesInsiderTheme {
        EventDetailActions(
            event = Event.preview.copy(price = "$25", affiliateUrl = "https://www.ticketmaster.com/e/1"),
            offersAddToCalendar = true,
            calendarAdded = false,
            isReminderSet = false,
            showReminderButton = true,
            onAddToCalendar = {},
            onToggleReminder = {},
            onOpenSourceUrl = {},
        )
    }
}

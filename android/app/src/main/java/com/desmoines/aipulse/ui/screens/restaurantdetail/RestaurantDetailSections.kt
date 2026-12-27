package com.desmoines.aipulse.ui.screens.restaurantdetail

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.MenuBook
import androidx.compose.material.icons.filled.Directions
import androidx.compose.material.icons.filled.EventSeat
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Language
import androidx.compose.material.icons.filled.LocationOn
import androidx.compose.material.icons.filled.MyLocation
import androidx.compose.material.icons.filled.Phone
import androidx.compose.material.icons.filled.Star
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.desmoines.aipulse.data.model.LocalDiningGuide
import com.desmoines.aipulse.data.model.Restaurant
import com.desmoines.aipulse.data.model.RestaurantLifecycle
import com.desmoines.aipulse.data.model.RestaurantStatusText
import com.desmoines.aipulse.data.model.aboutSource
import com.desmoines.aipulse.data.model.aboutText
import com.desmoines.aipulse.data.model.currentWriteup
import com.desmoines.aipulse.data.model.lifecycle
import com.desmoines.aipulse.data.model.lifecycleLabel
import com.desmoines.aipulse.ui.theme.StatusError
import com.desmoines.aipulse.ui.theme.StatusSuccess
import com.desmoines.aipulse.util.HoursTrust
import com.desmoines.aipulse.util.rememberHapticPerformer
import java.time.Instant

// region Banner

/** "Permanently closed", "Temporarily closed" or the opening label, under the photo. */
@Composable
internal fun RestaurantLifecycleBanner(restaurant: Restaurant, now: Instant) {
    val label = restaurant.lifecycleLabel(now) ?: return
    val closed = restaurant.lifecycle.isClosed
    val container = if (closed) MaterialTheme.colorScheme.errorContainer else MaterialTheme.colorScheme.secondaryContainer
    val content = if (closed) MaterialTheme.colorScheme.onErrorContainer else MaterialTheme.colorScheme.onSecondaryContainer
    Surface(color = container, contentColor = content, modifier = Modifier.fillMaxWidth()) {
        Text(
            text = label,
            style = MaterialTheme.typography.titleMedium,
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp).semantics { heading() },
        )
    }
}

@Composable
internal fun DetailNotice(text: String) {
    Row(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Icon(
            Icons.Filled.Info,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(20.dp),
        )
        Text(text, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

// endregion

// region Actions

/** Buttons wrap rather than squeeze, so the labels survive a large font size. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun RestaurantActionButtons(restaurant: Restaurant, closed: Boolean, actions: RestaurantDetailActions) {
    val name = restaurant.name
    val reserve = restaurant.reserveLink.takeIf { !closed }
    val menu = restaurant.menuLink.takeIf { !closed }
    val call = restaurant.callUri != null && !closed
    val website = restaurant.websiteUri != null
    val directions = restaurant.coordinate != null
    if (reserve == null && menu == null && !call && !website && !directions) return

    FlowRow(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(top = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        if (directions) {
            ActionButton("Directions", Icons.Filled.Directions, "Get directions to $name", primary = true, actions.onOpenDirections)
        }
        if (call) ActionButton("Call", Icons.Filled.Phone, "Call $name", onClick = actions.onCall)
        if (reserve != null) {
            val via = restaurant.reservationProvider?.trim()?.takeIf { it.isNotEmpty() && restaurant.reservationUrl == reserve }
            val label = "Reserve at $name" + (via?.let { " with $it" } ?: "")
            ActionButton("Reserve", Icons.Filled.EventSeat, label) { actions.onOpenLink(reserve) }
        }
        if (menu != null) {
            ActionButton("Menu", Icons.AutoMirrored.Filled.MenuBook, "Open the menu for $name") { actions.onOpenLink(menu) }
        }
        if (website) ActionButton("Website", Icons.Filled.Language, "Visit $name website", onClick = actions.onOpenWebsite)
    }
}

@Composable
private fun ActionButton(
    text: String,
    icon: ImageVector,
    label: String,
    primary: Boolean = false,
    onClick: () -> Unit,
) {
    val haptic = rememberHapticPerformer()
    val tap = {
        haptic.medium()
        onClick()
    }
    val modifier = Modifier.heightIn(min = 48.dp).semantics { contentDescription = label }
    val shape = RoundedCornerShape(12.dp)
    val body: @Composable () -> Unit = {
        Icon(icon, contentDescription = null, modifier = Modifier.size(18.dp))
        Spacer(modifier = Modifier.width(6.dp))
        Text(text, style = MaterialTheme.typography.labelLarge)
    }
    if (primary) {
        Button(onClick = tap, modifier = modifier, shape = shape) { body() }
    } else {
        FilledTonalButton(onClick = tap, modifier = modifier, shape = shape) { body() }
    }
}

// endregion

// region Facts

@Composable
internal fun RestaurantFacts(
    restaurant: Restaurant,
    closed: Boolean,
    distanceText: String?,
    now: Instant,
    actions: RestaurantDetailActions,
) {
    Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        val rating = restaurant.ratingLine
        val price = restaurant.priceRange?.takeIf { it.isNotBlank() }
        if (rating != null || price != null) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                if (rating != null) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        modifier = Modifier.weight(1f, fill = false).semantics(mergeDescendants = true) {
                            contentDescription = "Rated $rating"
                        },
                    ) {
                        Icon(
                            Icons.Filled.Star,
                            contentDescription = null,
                            tint = StarYellow,
                            modifier = Modifier.size(18.dp),
                        )
                        Text(rating, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
                    }
                }
                if (price != null) {
                    Text(
                        text = price,
                        style = MaterialTheme.typography.bodyMedium,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.semantics { restaurant.spokenPrice?.let { contentDescription = "Price: $it" } },
                    )
                }
            }
        }
        // A paid placement is named as one; a sponsorship also sets is_featured.
        val sponsored = restaurant.isActivelySponsored(now)
        if (sponsored || restaurant.isFeatured == true) {
            Text(
                if (sponsored) "Sponsored" else "Featured",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }

        HorizontalDivider()
        if (restaurant.displayLocation.isNotEmpty()) FactRow(Icons.Filled.LocationOn, restaurant.displayLocation)
        if (restaurant.coordinate != null && distanceText != null) FactRow(Icons.Filled.MyLocation, distanceText)
        val phone = restaurant.phone?.takeIf { it.isNotBlank() && restaurant.callUri != null }
        if (phone != null && !closed) {
            FactRow(Icons.Filled.Phone, phone, onClickLabel = "Call", onClick = actions.onCall)
        }
        if (restaurant.websiteUri != null) {
            FactRow(Icons.Filled.Language, "Visit website", onClickLabel = "Open website", onClick = actions.onOpenWebsite)
        }
    }
}

private val StarYellow = Color(0xFFFFC107)

@Composable
private fun FactRow(icon: ImageVector, text: String, onClickLabel: String? = null, onClick: (() -> Unit)? = null) {
    val tap = if (onClick != null) {
        Modifier.clickable(onClickLabel = onClickLabel, role = Role.Button, onClick = onClick).heightIn(min = 48.dp)
    } else {
        Modifier.heightIn(min = 32.dp)
    }
    Row(modifier = Modifier.fillMaxWidth().then(tap), verticalAlignment = Alignment.CenterVertically) {
        Icon(
            icon,
            contentDescription = null,
            tint = if (onClick != null) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(24.dp),
        )
        Spacer(modifier = Modifier.width(12.dp))
        Text(
            text,
            style = MaterialTheme.typography.bodyMedium,
            fontWeight = if (onClick != null) FontWeight.SemiBold else FontWeight.Normal,
        )
    }
}

// endregion

// region Hours

/** The status now, the week with today in bold, and where the hours came from. */
@Composable
internal fun RestaurantHoursSection(restaurant: Restaurant, now: Instant, isComplete: Boolean) {
    // A place that hasn't opened has a banner; regular hours would read as open.
    if (restaurant.lifecycle != RestaurantLifecycle.OPEN) return
    val status = RestaurantStatusText.detail(restaurant, now)
    val isUnknown = status.text == RestaurantStatusText.UNKNOWN_HOURS
    if (isUnknown && !isComplete) return

    Column(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(bottom = 16.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        SectionTitle("Hours")
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (!isUnknown) StatusDot(status.tone)
            Text(status.text, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.SemiBold)
        }
        HoursTrust.week(restaurant.hoursJson, now).forEach { day ->
            Text(
                text = day.text,
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = if (day.isToday) FontWeight.Bold else FontWeight.Normal,
                color = if (day.isToday) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.semantics { if (day.isToday) contentDescription = "Today, ${day.text}" },
            )
        }
        HoursTrust.trustLine(restaurant.hoursJson, restaurant.hoursCheckedAt, now)?.let {
            Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

/** Colour lives in the dot only; the words beside it stay readable in both themes. */
@Composable
internal fun StatusDot(tone: RestaurantStatusText.Tone, modifier: Modifier = Modifier) {
    val color = when (tone) {
        RestaurantStatusText.Tone.OPEN -> StatusSuccess
        RestaurantStatusText.Tone.CLOSED -> StatusError
        RestaurantStatusText.Tone.NEUTRAL -> MaterialTheme.colorScheme.outline
    }
    Box(modifier = modifier.size(8.dp).clip(CircleShape).background(color))
}

@Composable
private fun SectionTitle(text: String, modifier: Modifier = Modifier) {
    Text(
        text,
        style = MaterialTheme.typography.titleMedium,
        fontWeight = FontWeight.Bold,
        modifier = modifier.semantics { heading() },
    )
}

// endregion

// region About and guide

@Composable
internal fun RestaurantAbout(restaurant: Restaurant, now: Instant) {
    restaurant.aboutText()?.let { text ->
        TextSection {
            SectionTitle("About")
            restaurant.aboutSource?.let {
                Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            BodyText(text)
        }
    }
    restaurant.currentWriteup(now)?.let { text ->
        TextSection { SectionTitle("Our writeup"); BodyText(text); AiAssistedLabel() }
    }
}

@Composable
internal fun LocalDiningGuideSection(restaurant: Restaurant, now: Instant) {
    val guide = LocalDiningGuide.from(restaurant, now) ?: return
    TextSection {
        SectionTitle("Local dining guide")
        guide.summary?.let { BodyText(it) }
        guide.facts.forEach { fact ->
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                BodyText("\u2022")
                BodyText(fact)
            }
        }
        AiAssistedLabel()
    }
}

@Composable
private fun TextSection(content: @Composable () -> Unit) {
    Column(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(bottom = 16.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) { content() }
}

@Composable
private fun BodyText(text: String) =
    Text(text, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)

@Composable
private fun AiAssistedLabel() {
    var showWhy by remember { mutableStateOf(false) }
    TextButton(onClick = { showWhy = true }, modifier = Modifier.heightIn(min = 48.dp)) {
        Icon(Icons.Filled.Info, contentDescription = null, modifier = Modifier.size(18.dp))
        Spacer(modifier = Modifier.width(6.dp))
        Text("AI-assisted", color = MaterialTheme.colorScheme.onSurface)
    }
    if (showWhy) {
        AlertDialog(
            onDismissRequest = { showWhy = false },
            title = { Text("AI-assisted") },
            text = {
                Text("Drafted with AI from public information. Check hours, prices and details with the restaurant.")
            },
            confirmButton = { TextButton(onClick = { showWhy = false }) { Text("OK") } },
        )
    }
}

// endregion

// region Closure report

@Composable
internal fun ReportClosedRow(restaurant: Restaurant, onOpen: () -> Unit) {
    if (restaurant.lifecycle == RestaurantLifecycle.CLOSED_PERMANENTLY) return
    TextButton(onClick = onOpen, modifier = Modifier.padding(horizontal = 4.dp).heightIn(min = 48.dp)) {
        Text("Has this place closed? Report it", color = MaterialTheme.colorScheme.onSurface)
    }
}

@Composable
internal fun ReportClosedDialog(name: String, report: ClosureReportState, actions: RestaurantDetailActions) {
    val sent = report.sentMessage
    AlertDialog(
        onDismissRequest = actions.onDismissReport,
        title = { Text(if (sent == null) "Report $name as closed" else "Report sent") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (sent != null) {
                    Text(sent, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
                } else {
                    OutlinedTextField(
                        value = report.note,
                        onValueChange = actions.onReportNote,
                        label = { Text("What did you see? (optional)") },
                        supportingText = { Text("${report.note.length} of ${ClosureReportState.MAX_NOTE}") },
                        enabled = !report.isSending,
                        minLines = 3,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    report.error?.let {
                        Text(
                            it,
                            color = MaterialTheme.colorScheme.error,
                            modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                        )
                    }
                }
            }
        },
        confirmButton = {
            if (sent != null) {
                TextButton(onClick = actions.onDismissReport) { Text("Done") }
            } else {
                TextButton(onClick = actions.onSendReport, enabled = !report.isSending) {
                    if (report.isSending) {
                        CircularProgressIndicator(
                            modifier = Modifier.size(18.dp).semantics { contentDescription = "Sending" },
                            strokeWidth = 2.dp,
                        )
                    } else {
                        Text("Send report")
                    }
                }
            }
        },
        dismissButton = {
            if (sent == null) {
                TextButton(onClick = actions.onDismissReport, enabled = !report.isSending) { Text("Cancel") }
            }
        },
    )
}

// endregion

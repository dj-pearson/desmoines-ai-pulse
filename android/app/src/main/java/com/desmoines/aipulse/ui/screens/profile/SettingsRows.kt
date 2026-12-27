package com.desmoines.aipulse.ui.screens.profile

import androidx.compose.ui.platform.LocalContext
import com.desmoines.aipulse.util.SafeLinkLauncher
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp

// The rows Settings and the screens under it are built from.

private val ROW_MIN_HEIGHT = 48.dp

/** Where a row's text starts: 16dp margin, 24dp icon, 12dp gap. */
private val TEXT_INSET = 52.dp

@Composable
internal fun SectionHeader(title: String) {
    Text(
        text = title,
        style = MaterialTheme.typography.titleSmall,
        fontWeight = FontWeight.SemiBold,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier
            .padding(horizontal = 16.dp, vertical = 12.dp)
            .semantics { heading() },
    )
}

@Composable
internal fun SettingsRow(
    icon: ImageVector,
    title: String,
    subtitle: String? = null,
    showChevron: Boolean = false,
    onClick: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(role = Role.Button, onClick = onClick)
            .heightIn(min = ROW_MIN_HEIGHT)
            .padding(horizontal = 16.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            icon,
            contentDescription = null,
            modifier = Modifier.size(24.dp),
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Spacer(modifier = Modifier.width(12.dp))
        // Weighted, so a long title wraps instead of pushing the value away.
        Text(title, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
        if (subtitle != null) {
            Spacer(modifier = Modifier.width(8.dp))
            Text(
                text = subtitle,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.weight(1f, fill = false),
            )
            Spacer(modifier = Modifier.width(4.dp))
        }
        if (showChevron) {
            Icon(
                Icons.AutoMirrored.Filled.KeyboardArrowRight,
                contentDescription = null,
                modifier = Modifier.size(20.dp),
                tint = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.5f),
            )
        }
    }
}

/**
 * A switch and its label as one control: tapping either flips it, and TalkBack
 * reads the title with the state. The Switch itself takes no clicks, or it
 * would be a second, nameless control.
 */
@Composable
internal fun SettingsToggleRow(
    icon: ImageVector,
    title: String,
    subtitle: String? = null,
    checked: Boolean,
    enabled: Boolean = true,
    onCheckedChange: (Boolean) -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .toggleable(
                value = checked,
                enabled = enabled,
                role = Role.Switch,
                onValueChange = onCheckedChange,
            )
            .heightIn(min = ROW_MIN_HEIGHT)
            .padding(horizontal = 16.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            icon,
            contentDescription = null,
            modifier = Modifier.size(24.dp),
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Spacer(modifier = Modifier.width(12.dp))
        Column(modifier = Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodyLarge)
            if (subtitle != null) {
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        Spacer(modifier = Modifier.width(8.dp))
        Switch(checked = checked, onCheckedChange = null, enabled = enabled)
    }
}

/** Why the switch above snapped back. Without it the app seems to ignore the tap. */
@Composable
internal fun SettingsRowError(message: String) {
    Text(
        text = message,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.error,
        modifier = Modifier
            .padding(start = TEXT_INSET, end = 16.dp, bottom = 8.dp)
            .semantics { liveRegion = LiveRegionMode.Polite },
    )
}

/**
 * An account switch in whichever state its value is in. It is a switch only when
 * the value is known: while loading it is a spinner, and after a failed read a
 * Retry, because an "off" that nobody read would be a claim about consent.
 */
@Composable
internal fun PreferenceSwitchRow(
    icon: ImageVector,
    title: String,
    footer: String,
    preference: PreferenceSwitch,
    onCheckedChange: (Boolean) -> Unit,
    onRetry: () -> Unit,
) {
    val value = preference.enabled
    if (value != null) {
        SettingsToggleRow(
            icon = icon,
            title = title,
            subtitle = footer,
            checked = value,
            enabled = preference.canToggle,
            onCheckedChange = onCheckedChange,
        )
    } else {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = ROW_MIN_HEIGHT)
                .padding(horizontal = 16.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                icon,
                contentDescription = null,
                modifier = Modifier.size(24.dp),
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Spacer(modifier = Modifier.width(12.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(title, style = MaterialTheme.typography.bodyLarge)
                Text(
                    text = if (preference.loadFailed) "Couldn't load" else footer,
                    style = MaterialTheme.typography.bodySmall,
                    color = if (preference.loadFailed) MaterialTheme.colorScheme.error
                    else MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            Spacer(modifier = Modifier.width(8.dp))
            if (preference.loadFailed) {
                TextButton(
                    onClick = onRetry,
                    modifier = Modifier.semantics { contentDescription = "Retry loading $title" },
                ) { Text("Retry") }
            } else {
                CircularProgressIndicator(
                    modifier = Modifier
                        .size(24.dp)
                        .semantics { contentDescription = "Loading $title" },
                    strokeWidth = 2.dp,
                )
            }
        }
    }
    preference.error?.let { SettingsRowError(it) }
}

/** "Personalized Suggestions", the same row in Settings and on the picks screen. */
@Composable
internal fun PersonalizationRow(
    preference: PreferenceSwitch,
    onCheckedChange: (Boolean) -> Unit,
    onRetry: () -> Unit,
) {
    PreferenceSwitchRow(
        icon = Icons.Default.AutoAwesome,
        title = "Personalized Suggestions",
        footer = "Rank For You from the events you swipe and save",
        preference = preference,
        onCheckedChange = onCheckedChange,
        onRetry = onRetry,
    )
}

/** Why a deletion was refused, with the way forward when there is one. */
@Composable
internal fun DeletionFailureDialog(
    failure: AccountDeletionFailure,
    onDismiss: () -> Unit,
) {
    val context = LocalContext.current
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Account not deleted") },
        text = { Text(failure.message) },
        confirmButton = {
            if (failure.offersManageSubscription) {
                TextButton(
                    onClick = {
                        SafeLinkLauncher.openUrl(context, AccountDeletionFailure.MANAGE_URL)
                        onDismiss()
                    },
                ) { Text("Manage subscription") }
            } else {
                TextButton(onClick = onDismiss) { Text("OK") }
            }
        },
        dismissButton = if (failure.offersManageSubscription) {
            { TextButton(onClick = onDismiss) { Text("Close") } }
        } else {
            null
        },
    )
}

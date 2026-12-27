package com.desmoines.aipulse.ui.screens.profile

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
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
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.desmoines.aipulse.data.model.TasteSignal
import com.desmoines.aipulse.util.InterestCatalog

/** "What shapes your picks": the activity For You ranks on, in words, each with a way to remove it. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TasteSignalsScreen(
    state: TasteSignalsState,
    personalization: Boolean,
    personalizationError: String?,
    interests: List<String>,
    onTogglePersonalization: (Boolean) -> Unit,
    onRemove: (TasteSignal) -> Unit,
    onClearAll: () -> Unit,
    onRetry: () -> Unit,
    onDismissMessage: () -> Unit,
    onEditInterests: () -> Unit,
    onNavigateBack: () -> Unit,
) {
    val resources = LocalContext.current.resources
    var confirmClear by rememberSaveable { mutableStateOf(false) }

    if (confirmClear) {
        AlertDialog(
            onDismissRequest = { confirmClear = false },
            title = { Text("Clear all signals?") },
            text = { Text("For You starts over. Your saved events stay saved.") },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmClear = false
                        onClearAll()
                    },
                ) { Text("Clear all") }
            },
            dismissButton = { TextButton(onClick = { confirmClear = false }) { Text("Cancel") } },
        )
    }

    state.message?.let { message ->
        AlertDialog(
            onDismissRequest = onDismissMessage,
            text = { Text(message) },
            confirmButton = { TextButton(onClick = onDismissMessage) { Text("OK") } },
        )
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("What shapes your picks") },
                navigationIcon = {
                    IconButton(onClick = onNavigateBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back")
                    }
                },
            )
        },
    ) { padding ->
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
        ) {
            if (!personalization) {
                item {
                    Text(
                        "Personalized Suggestions is off, so these aren't being used.",
                        style = MaterialTheme.typography.bodyMedium,
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                    )
                }
            }
            item {
                SettingsToggleRow(
                    icon = Icons.Default.AutoAwesome,
                    title = "Personalized Suggestions",
                    subtitle = "Rank For You from the events you swipe and save",
                    checked = personalization,
                    onCheckedChange = onTogglePersonalization,
                )
                personalizationError?.let { SettingsRowError(it) }
                HorizontalDivider(modifier = Modifier.padding(horizontal = 16.dp))
            }

            item { SectionHeader("From what you do here") }
            when (state.load) {
                TasteSignalsState.Load.CHECKING, TasteSignalsState.Load.NOT_SUPPORTED -> item {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(32.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        CircularProgressIndicator(
                            modifier = Modifier.semantics { contentDescription = "Loading what shapes your picks" },
                        )
                    }
                }
                TasteSignalsState.Load.FAILED -> item {
                    Column(
                        modifier = Modifier.padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text("Couldn't load what shapes your picks. Check your connection and try again.")
                        OutlinedButton(onClick = onRetry) { Text("Retry") }
                    }
                }
                TasteSignalsState.Load.READY -> {
                    if (state.signals.isEmpty()) {
                        item {
                            Column(modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) {
                                Text("Nothing yet", style = MaterialTheme.typography.titleMedium)
                                Text(
                                    "Swipe, save or open events and what they have in common shows up here.",
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                    } else {
                        items(state.signals) { signal ->
                            SignalRow(
                                text = TasteSignalWording.describe(signal) { id, count ->
                                    resources.getQuantityString(id, count, count)
                                },
                                category = TasteSignalWording.categoryName(signal),
                                enabled = !state.isRemoving,
                                onRemove = { onRemove(signal) },
                            )
                        }
                        item {
                            Text(
                                "Removing a signal keeps your saved events. New activity counts again.",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                            )
                            TextButton(
                                onClick = { confirmClear = true },
                                enabled = !state.isRemoving,
                                modifier = Modifier.padding(horizontal = 4.dp),
                            ) { Text("Clear all") }
                        }
                    }
                }
            }

            item {
                HorizontalDivider(modifier = Modifier.padding(horizontal = 16.dp))
                SectionHeader("Interests on your profile")
                Text(
                    text = interests.joinToString(", ", transform = InterestCatalog::label).ifEmpty { "None picked" },
                    style = MaterialTheme.typography.bodyLarge,
                    modifier = Modifier.padding(horizontal = 16.dp),
                )
                TextButton(
                    onClick = onEditInterests,
                    modifier = Modifier.padding(start = 4.dp, bottom = 24.dp),
                ) { Text("Edit interests") }
            }
        }
    }
}

@Composable
private fun SignalRow(text: String, category: String, enabled: Boolean, onRemove: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .padding(start = 16.dp, end = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(text, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
        TextButton(
            onClick = onRemove,
            enabled = enabled,
            modifier = Modifier.semantics { contentDescription = "Remove $category" },
        ) { Text("Remove") }
    }
}

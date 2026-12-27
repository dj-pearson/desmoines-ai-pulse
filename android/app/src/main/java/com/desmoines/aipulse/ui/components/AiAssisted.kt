package com.desmoines.aipulse.ui.components

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import com.desmoines.aipulse.ui.theme.DesMoinesInsiderTheme
import com.desmoines.aipulse.util.AiText

/**
 * A section heading, with an "AI-assisted" tag when the copy under it is
 * model-written. Tapping the tag says what that means here; it drops below the
 * heading when the two don't fit on one line.
 *
 * @param explanation null for copy a person wrote
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun AiAssistedHeading(title: String, explanation: String?, modifier: Modifier = Modifier) {
    var showExplanation by rememberSaveable(title) { mutableStateOf(false) }
    Column(modifier = modifier.fillMaxWidth()) {
        FlowRow(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            itemVerticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = title,
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.Bold,
                modifier = Modifier.semantics { heading() },
            )
            if (explanation != null) {
                Row(
                    modifier = Modifier
                        .clickable(
                            role = Role.Button,
                            onClickLabel = if (showExplanation) "hide how this was written" else "explain how this was written",
                        ) { showExplanation = !showExplanation }
                        .semantics { stateDescription = if (showExplanation) "Expanded" else "Collapsed" }
                        .heightIn(min = 48.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Icon(
                        imageVector = Icons.Outlined.Info,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.size(16.dp),
                    )
                    Text(
                        text = "AI-assisted",
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
        if (explanation != null) {
            AnimatedVisibility(visible = showExplanation) {
                Text(
                    text = explanation,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(bottom = 8.dp),
                )
            }
        }
    }
}

/** Stored copy as paragraphs, without the markdown marks and model labels some rows carry. */
@Composable
fun PlainTextBlocks(text: String, modifier: Modifier = Modifier) {
    val blocks = remember(text) { AiText.blocks(text) }
    Column(modifier = modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        blocks.forEach { block ->
            Text(
                text = block.text,
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = if (block.isHeading) FontWeight.SemiBold else null,
                color = if (block.isHeading) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Preview(showBackground = true)
@Composable
private fun AiAssistedPreview() {
    DesMoinesInsiderTheme {
        Column(modifier = Modifier.padding(16.dp)) {
            AiAssistedHeading(title = "About", explanation = "Written with AI.")
            PlainTextBlocks("**Baseball**\n\nLive baseball at Principal Park.")
        }
    }
}

package com.desmoines.aipulse.ui.screens.profile

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.filled.StarOutline
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.desmoines.aipulse.data.model.SupportMessage
import com.desmoines.aipulse.data.model.SupportRequest
import com.desmoines.aipulse.ui.components.BrandPrimaryButton
import com.desmoines.aipulse.ui.components.account.InlineError
import com.desmoines.aipulse.ui.theme.PremiumTokens

/** Settings > Your requests: the list, and one request's conversation over it. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SupportRequestsScreen(
    state: SupportRequestsState,
    onOpen: (String) -> Unit,
    onClose: () -> Unit,
    onRefresh: () -> Unit,
    onDraftChange: (String) -> Unit,
    onSendReply: () -> Unit,
    onScoreChange: (Int) -> Unit,
    onCommentChange: (String) -> Unit,
    onSubmitRating: () -> Unit,
    onNavigateBack: () -> Unit,
) {
    val open = state.open
    BackHandler(enabled = open != null, onBack = onClose)

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(if (open == null) "Your requests" else "Request") },
                navigationIcon = {
                    IconButton(onClick = if (open == null) onNavigateBack else onClose) {
                        Icon(
                            Icons.AutoMirrored.Filled.ArrowBack,
                            contentDescription = if (open == null) "Back" else "Back to your requests",
                        )
                    }
                },
            )
        },
    ) { padding ->
        val content = Modifier
            .fillMaxSize()
            .padding(padding)
            .consumeWindowInsets(padding)
        when (state.load) {
            SupportRequestsState.Load.LOADING -> Box(content, contentAlignment = Alignment.Center) {
                CircularProgressIndicator(
                    modifier = Modifier.semantics { contentDescription = "Loading your requests" },
                )
            }
            SupportRequestsState.Load.FAILED -> Column(
                modifier = content.padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                InlineError("Couldn't load your requests. Check your connection and try again.")
                OutlinedButton(onClick = onRefresh) { Text("Retry") }
            }
            SupportRequestsState.Load.READY -> PullToRefreshBox(
                isRefreshing = state.isRefreshing,
                onRefresh = onRefresh,
                modifier = content,
            ) {
                if (open == null) {
                    RequestList(state, onOpen)
                } else {
                    RequestThread(
                        request = open,
                        state = state,
                        onDraftChange = onDraftChange,
                        onSendReply = onSendReply,
                        onScoreChange = onScoreChange,
                        onCommentChange = onCommentChange,
                        onSubmitRating = onSubmitRating,
                    )
                }
            }
        }
    }
}

@Composable
private fun RequestList(
    state: SupportRequestsState,
    onOpen: (String) -> Unit,
) {
    LazyColumn(modifier = Modifier.fillMaxSize()) {
        if (state.refreshFailed) item { RefreshFailed() }
        if (state.openIsGone) {
            item {
                Text(
                    "We couldn't find that request. It may have been joined with another one below.",
                    style = MaterialTheme.typography.bodyMedium,
                    modifier = Modifier
                        .padding(16.dp)
                        .semantics { liveRegion = LiveRegionMode.Polite },
                )
            }
        }
        if (state.requests.isEmpty()) {
            item {
                Column(
                    modifier = Modifier.padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text("Nothing yet", style = MaterialTheme.typography.titleMedium)
                    // Email isn't matched to an account, so it isn't promised here.
                    Text(
                        "Questions you send from our website while signed in show up here with our answers. " +
                            "If you emailed us, we answer by email.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
        items(state.requests, key = { it.id }) { request ->
            RequestRow(request, onClick = { onOpen(request.id) })
            HorizontalDivider(modifier = Modifier.padding(horizontal = 16.dp))
        }
    }
}

@Composable
private fun RequestRow(request: SupportRequest, onClick: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(role = Role.Button, onClick = onClick)
            .heightIn(min = 56.dp)
            .padding(horizontal = 16.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                request.title,
                style = MaterialTheme.typography.bodyLarge,
                fontWeight = FontWeight.Medium,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            Text(request.statusText, style = MaterialTheme.typography.bodyMedium)
            Text(
                request.activityText,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        Icon(
            Icons.AutoMirrored.Filled.KeyboardArrowRight,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

@Composable
private fun RequestThread(
    request: SupportRequest,
    state: SupportRequestsState,
    onDraftChange: (String) -> Unit,
    onSendReply: () -> Unit,
    onScoreChange: (Int) -> Unit,
    onCommentChange: (String) -> Unit,
    onSubmitRating: () -> Unit,
) {
    val conversation = request.conversation
    val listState = rememberLazyListState()
    // Opens on the newest message, and follows a reply that was just sent.
    LaunchedEffect(request.id, conversation.size) {
        listState.scrollToItem(if (conversation.size > 1) conversation.size else 0)
    }

    LazyColumn(
        state = listState,
        modifier = Modifier
            .fillMaxSize()
            .imePadding(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        // Item 0, so a message's index in the list is its number in the thread.
        item(key = "heading") {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(
                    request.title,
                    style = MaterialTheme.typography.titleMedium,
                    modifier = Modifier.semantics { heading() },
                )
                Text(
                    request.statusText,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                if (state.refreshFailed) RefreshFailed(PaddingValues(0.dp))
            }
        }
        items(conversation, key = { it.id }) { MessageBlock(it) }
        if (state.showsRating) {
            item(key = "rating") {
                RatingSection(state.rating, onScoreChange, onCommentChange, onSubmitRating)
            }
        }
        item(key = "reply") {
            ReplySection(request.isFinished, state.draft, onDraftChange, onSendReply)
        }
    }
}

@Composable
private fun MessageBlock(message: SupportMessage) {
    val shape = PremiumTokens.ShapeMd
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .then(
                if (message.isFromOwner) Modifier
                else Modifier
                    .background(MaterialTheme.colorScheme.surfaceVariant, shape)
                    .padding(12.dp),
            ),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Text(
            "${message.senderName}, ${SupportRequest.timeText(message.createdAt)}",
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        // Selectable, so a link or a confirmation number can be copied out.
        SelectionContainer {
            Text(
                message.body,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurface,
            )
        }
    }
}

@Composable
private fun ReplySection(
    isFinished: Boolean,
    draft: ReplyDraft,
    onDraftChange: (String) -> Unit,
    onSendReply: () -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        HorizontalDivider()
        OutlinedTextField(
            value = draft.text,
            onValueChange = onDraftChange,
            modifier = Modifier.fillMaxWidth(),
            label = { Text(if (isFinished) "Not sorted? Reply to reopen this" else "Your reply") },
            readOnly = draft.isSending,
            minLines = 3,
            isError = draft.isTooLong,
            supportingText = lengthText(draft.length, SupportRequest.MAX_REPLY_LENGTH),
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
        )
        if (draft.sendFailed) InlineError("Your reply didn't send. It's still here, so you can try again.")
        if (draft.sent) Notice("Sent. We'll email you when there's an answer.")
        BrandPrimaryButton(
            onClick = onSendReply,
            modifier = Modifier.fillMaxWidth(),
            enabled = draft.canSend,
            isLoading = draft.isSending,
            text = if (draft.sendFailed) "Try again" else "Send reply",
        )
    }
}

@Composable
private fun RatingSection(
    form: RatingForm,
    onScoreChange: (Int) -> Unit,
    onCommentChange: (String) -> Unit,
    onSubmit: () -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        HorizontalDivider()
        if (form.result == null) {
            Text("How did we do, from 1 to 5?", style = MaterialTheme.typography.titleSmall)
            Row(modifier = Modifier.selectableGroup()) {
                for (score in 1..5) {
                    val filled = score <= form.score
                    Box(
                        modifier = Modifier
                            .size(48.dp)
                            .selectable(
                                selected = score == form.score,
                                enabled = !form.isSubmitting,
                                role = Role.RadioButton,
                                onClick = { onScoreChange(score) },
                            ),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(
                            if (filled) Icons.Filled.Star else Icons.Filled.StarOutline,
                            contentDescription = if (score == 1) "1 star" else "$score stars",
                            modifier = Modifier.size(32.dp),
                            tint = if (filled) MaterialTheme.colorScheme.primary
                            else MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }
        form.statusText?.let { Notice(it) }
        if (form.result?.reEscalated == true) {
            Text("Sorry it fell short. A person will take another look.", style = MaterialTheme.typography.bodyMedium)
        }
        if (form.commentState == RatingForm.CommentState.OPEN) {
            OutlinedTextField(
                value = form.comment,
                onValueChange = onCommentChange,
                modifier = Modifier.fillMaxWidth(),
                label = { Text(if (form.result == null) "Comments (optional)" else "Add comments (optional)") },
                readOnly = form.isSubmitting,
                minLines = 2,
                isError = form.isCommentTooLong,
                supportingText = lengthText(form.comment.trim().length, RatingForm.MAX_COMMENT_LENGTH),
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
            )
            form.error?.let { InlineError(it) }
            OutlinedButton(onClick = onSubmit, enabled = form.canSubmit) {
                Text(
                    when {
                        form.isSubmitting -> "Sending..."
                        form.error != null -> "Try again"
                        form.result != null -> "Send comment"
                        else -> "Send rating"
                    },
                )
            }
        }
    }
}

/** Nothing until the end is near, then how much is used, then what to do about it. */
private fun lengthText(length: Int, max: Int): (@Composable () -> Unit)? = when {
    length > max -> { { Text("$length of $max characters. Shorten it to send it.") } }
    length > max * 9 / 10 -> { { Text("$length of $max characters") } }
    else -> null
}

@Composable
private fun RefreshFailed(padding: PaddingValues = PaddingValues(16.dp)) {
    InlineError("Couldn't refresh. This may be out of date.", modifier = Modifier.padding(padding))
}

@Composable
private fun Notice(text: String) {
    Text(
        text = text,
        style = MaterialTheme.typography.bodyMedium,
        modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
    )
}

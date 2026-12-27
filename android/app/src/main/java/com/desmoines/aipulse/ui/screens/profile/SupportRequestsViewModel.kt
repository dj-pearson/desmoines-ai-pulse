package com.desmoines.aipulse.ui.screens.profile

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.desmoines.aipulse.data.model.SupportMessage
import com.desmoines.aipulse.data.model.SupportRatingResult
import com.desmoines.aipulse.data.model.SupportRequest
import com.desmoines.aipulse.data.repository.AuthRepository
import com.desmoines.aipulse.data.repository.SupportRepository
import com.desmoines.aipulse.data.repository.SupportRepositoryImpl
import com.desmoines.aipulse.util.FetchGeneration
import com.desmoines.aipulse.util.SecondFactorGate
import com.desmoines.aipulse.util.userMessage
import dagger.hilt.android.lifecycle.HiltViewModel
import io.github.jan.supabase.auth.status.SessionStatus
import java.time.Instant
import java.util.UUID
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** The reply box under one request. */
data class ReplyDraft(
    val text: String = "",
    val isSending: Boolean = false,
    /** The last send failed. The text is still in the box. */
    val sendFailed: Boolean = false,
    val sent: Boolean = false,
    /** Kept across a retry of the same text, so a lost answer can't post it twice. */
    val messageId: String? = null,
) {
    val length: Int get() = text.trim().length
    val isTooLong: Boolean get() = length > SupportRequest.MAX_REPLY_LENGTH
    val canSend: Boolean get() = length > 0 && !isTooLong && !isSending
}

/**
 * Rating one resolved request. The score and the comment can arrive separately:
 * the comment box stays open after the score, because that is when people have
 * something to add.
 */
data class RatingForm(
    val score: Int = 0,
    val comment: String = "",
    val isSubmitting: Boolean = false,
    val error: String? = null,
    /** What the first submission from this screen got back. */
    val result: SupportRatingResult? = null,
    val commentState: CommentState = CommentState.OPEN,
) {
    enum class CommentState { OPEN, SAVED, REFUSED }

    val isCommentTooLong: Boolean get() = comment.trim().length > MAX_COMMENT_LENGTH

    val canSubmit: Boolean
        get() = !isSubmitting && score in 1..5 && !isCommentTooLong && commentState == CommentState.OPEN &&
            (result == null || comment.isNotBlank())

    val statusText: String?
        get() = when {
            result == null -> null
            commentState == CommentState.SAVED -> "Thanks. We have your rating and your comment."
            commentState == CommentState.REFUSED -> "This request already has a comment, so the new one wasn't added."
            result.alreadyRated -> "You've already rated this request. You can still add a comment."
            else -> "Thanks. You rated this $score out of 5."
        }

    companion object {
        /** support-csat-submit cuts a longer comment. */
        const val MAX_COMMENT_LENGTH = 1000
    }
}

data class SupportRequestsState(
    val load: Load = Load.LOADING,
    val requests: List<SupportRequest> = emptyList(),
    val isRefreshing: Boolean = false,
    /** A pull to refresh failed over a list that is still on screen. */
    val refreshFailed: Boolean = false,
    val openId: String? = null,
    val drafts: Map<String, ReplyDraft> = emptyMap(),
    val ratings: Map<String, RatingForm> = emptyMap(),
    val isSignedOut: Boolean = false,
) {
    enum class Load { LOADING, READY, FAILED }

    val open: SupportRequest? get() = requests.firstOrNull { it.id == openId }

    /** The open request left the list: support joined it with another one. */
    val openIsGone: Boolean get() = load == Load.READY && openId != null && open == null

    val draft: ReplyDraft get() = drafts[openId] ?: ReplyDraft()
    val rating: RatingForm get() = ratings[openId] ?: RatingForm()

    /**
     * A resolved request nobody has rated. A low score reopens the request, so
     * once rated here the form stays, or it would vanish mid-comment.
     */
    val showsRating: Boolean
        get() = open?.let { it.status == "resolved" && it.csatScore == null } == true || rating.result != null
}

/** Settings > Your requests: this account's support tickets, their replies, and a way to answer. */
@HiltViewModel
class SupportRequestsViewModel @Inject constructor(
    private val repository: SupportRepository,
    private val authRepository: AuthRepository,
    private val secondFactorGate: SecondFactorGate,
    private val saved: SavedStateHandle,
) : ViewModel() {

    private val _state = MutableStateFlow(SupportRequestsState())
    val state: StateFlow<SupportRequestsState> = _state.asStateFlow()

    private var userId: String? = null
    private val reads = FetchGeneration()

    init {
        authRepository.sessionStatus?.let { sessionStatus ->
            viewModelScope.launch {
                sessionStatus.collect { status ->
                    when (status) {
                        is SessionStatus.Authenticated -> {
                            val id = status.session.user?.id?.takeUnless { secondFactorGate.isOwed(status.session) }
                            if (id != userId) switchTo(id)
                        }
                        is SessionStatus.NotAuthenticated -> switchTo(null)
                        else -> Unit
                    }
                }
            }
        }
    }

    /** Start over for this account. What was typed comes back only to whoever typed it. */
    private fun switchTo(id: String?) {
        userId = id
        reads.bump()
        if (saved.get<String>(KEY_OWNER) != id) saved.keys().toList().forEach { saved.remove<String>(it) }
        if (id == null) {
            _state.value = SupportRequestsState(isSignedOut = true)
            return
        }
        saved[KEY_OWNER] = id
        _state.value = SupportRequestsState(
            openId = saved[KEY_OPEN],
            drafts = saved.keys().filter { it.startsWith(KEY_DRAFT) }.associate { key ->
                key.removePrefix(KEY_DRAFT) to ReplyDraft(text = saved.get<String>(key).orEmpty())
            },
        )
        refresh()
    }

    /**
     * Read the requests, or read them again. A failure over a list already on
     * screen leaves the list, and says so only when the person asked.
     */
    fun refresh(userAsked: Boolean = false) {
        val id = userId ?: return
        val token = reads.bump()
        _state.update {
            if (it.load == SupportRequestsState.Load.READY) it.copy(isRefreshing = userAsked, refreshFailed = false)
            else it.copy(load = SupportRequestsState.Load.LOADING)
        }
        viewModelScope.launch {
            val result = repository.fetchRequests(id)
            if (!reads.isCurrent(token)) return@launch
            _state.update { state ->
                result.fold(
                    onSuccess = {
                        state.copy(load = SupportRequestsState.Load.READY, requests = it, isRefreshing = false)
                    },
                    onFailure = {
                        if (state.load == SupportRequestsState.Load.READY) {
                            state.copy(isRefreshing = false, refreshFailed = userAsked)
                        } else {
                            state.copy(load = SupportRequestsState.Load.FAILED)
                        }
                    },
                )
            }
        }
    }

    /** Look for new replies. The first read is already on its way when the screen opens. */
    fun onResume() {
        if (_state.value.load != SupportRequestsState.Load.LOADING) refresh()
    }

    fun open(requestId: String) = setOpen(requestId)

    fun close() = setOpen(null)

    private fun setOpen(requestId: String?) {
        saved[KEY_OPEN] = requestId
        _state.update { it.copy(openId = requestId) }
    }

    // MARK: - Reply

    fun setDraft(text: String) {
        val requestId = _state.value.openId ?: return
        // What is being sent is what was in the box when Send was tapped.
        if (_state.value.draft.isSending) return
        saved[KEY_DRAFT + requestId] = text
        _state.update { it.copy(drafts = it.drafts + (requestId to ReplyDraft(text = text))) }
    }

    fun sendReply() {
        val id = userId ?: return
        val requestId = _state.value.open?.id ?: return
        val draft = _state.value.draft
        if (!draft.canSend) return
        val messageId = draft.messageId ?: UUID.randomUUID().toString()
        val body = draft.text.trim()
        updateDraft(requestId) { it.copy(isSending = true, sendFailed = false, messageId = messageId) }
        viewModelScope.launch {
            val result = repository.reply(requestId, messageId, body)
            if (id != userId) return@launch
            if (result.isFailure) {
                updateDraft(requestId) { it.copy(isSending = false, sendFailed = true) }
                return@launch
            }
            saved.remove<String>(KEY_DRAFT + requestId)
            val message = SupportMessage(messageId, SupportMessage.SENDER_USER, body, createdAt = Instant.now().toString())
            _state.update { state ->
                state.copy(
                    drafts = state.drafts + (requestId to ReplyDraft(sent = true)),
                    // Shown at once, whether or not the read below succeeds.
                    requests = state.requests.map { request ->
                        if (request.id != requestId || request.messages.any { it.id == messageId }) request
                        else request.copy(messages = request.messages + message)
                    },
                )
            }
            refresh()
        }
    }

    private fun updateDraft(requestId: String, change: (ReplyDraft) -> ReplyDraft) =
        _state.update { it.copy(drafts = it.drafts + (requestId to change(it.drafts[requestId] ?: ReplyDraft()))) }

    // MARK: - Rating

    fun setScore(score: Int) = editRating { if (it.result == null) it.copy(score = score) else it }

    fun setComment(comment: String) = editRating { it.copy(comment = comment) }

    private fun editRating(change: (RatingForm) -> RatingForm) {
        val requestId = _state.value.openId ?: return
        if (_state.value.rating.isSubmitting) return
        updateRating(requestId, change)
    }

    fun submitRating() {
        val id = userId ?: return
        val requestId = _state.value.open?.id ?: return
        val form = _state.value.rating
        if (!form.canSubmit) return
        val comment = form.comment.trim().ifEmpty { null }
        updateRating(requestId) { it.copy(isSubmitting = true, error = null) }
        viewModelScope.launch {
            val result = repository.rate(requestId, form.score, comment)
            if (id != userId) return@launch
            updateRating(requestId) { current ->
                result.fold(
                    onSuccess = { answer ->
                        current.copy(
                            isSubmitting = false,
                            result = current.result ?: answer,
                            // On a request rated before now, only commentSaved
                            // says the comment was taken.
                            commentState = when {
                                comment == null -> RatingForm.CommentState.OPEN
                                answer.alreadyRated && !answer.commentSaved -> RatingForm.CommentState.REFUSED
                                else -> RatingForm.CommentState.SAVED
                            },
                        )
                    },
                    onFailure = {
                        current.copy(
                            isSubmitting = false,
                            error = it.userMessage(SupportRepositoryImpl.RATING_FAILED_MESSAGE),
                        )
                    },
                )
            }
            if (result.isSuccess) refresh()
        }
    }

    private fun updateRating(requestId: String, change: (RatingForm) -> RatingForm) =
        _state.update { it.copy(ratings = it.ratings + (requestId to change(it.ratings[requestId] ?: RatingForm()))) }

    private companion object {
        const val KEY_OWNER = "owner"
        const val KEY_OPEN = "open"
        const val KEY_DRAFT = "draft:"
    }
}

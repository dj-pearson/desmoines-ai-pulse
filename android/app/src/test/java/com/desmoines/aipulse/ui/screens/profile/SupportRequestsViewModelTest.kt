package com.desmoines.aipulse.ui.screens.profile

import androidx.lifecycle.SavedStateHandle
import com.desmoines.aipulse.data.model.SupportMessage
import com.desmoines.aipulse.data.model.SupportRatingResult
import com.desmoines.aipulse.data.model.SupportRequest
import com.desmoines.aipulse.data.repository.AuthRepository
import com.desmoines.aipulse.data.repository.SupportRatingException
import com.desmoines.aipulse.data.repository.SupportRepository
import com.desmoines.aipulse.testing.TestSessions
import com.desmoines.aipulse.util.SecondFactorGate
import io.github.jan.supabase.auth.status.SessionSource
import io.github.jan.supabase.auth.status.SessionStatus
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import java.io.IOException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test

@OptIn(ExperimentalCoroutinesApi::class)
class SupportRequestsViewModelTest {

    private val dispatcher = StandardTestDispatcher()
    private val repository = mockk<SupportRepository>()
    private val authRepository = mockk<AuthRepository>(relaxed = true)
    private val session = MutableStateFlow<SessionStatus>(signedIn("user-1"))

    private fun signedIn(userId: String) =
        SessionStatus.Authenticated(TestSessions.session(userId = userId), SessionSource.Storage)

    private val request = SupportRequest(
        id = "t1",
        subject = "Refund",
        body = "Where is it?",
        status = "awaiting_user",
        createdAt = "2026-03-01T15:00:00+00:00",
        messages = listOf(SupportMessage("m1", "admin", "Sent today.", createdAt = "2026-03-01T16:00:00+00:00")),
    )
    private val resolved = request.copy(id = "t2", status = "resolved")

    @BeforeEach
    fun setup() {
        Dispatchers.setMain(dispatcher)
        every { authRepository.sessionStatus } returns session
        coEvery { repository.fetchRequests(any()) } returns Result.success(listOf(request, resolved))
        coEvery { repository.reply(any(), any(), any()) } returns Result.success(Unit)
        coEvery { repository.rate(any(), any(), any()) } returns Result.success(SupportRatingResult())
    }

    @AfterEach
    fun tearDown() = Dispatchers.resetMain()

    private fun viewModel(saved: SavedStateHandle = SavedStateHandle()) =
        SupportRequestsViewModel(repository, authRepository, SecondFactorGate(), saved)

    private fun TestScope.opened(id: String, saved: SavedStateHandle = SavedStateHandle()) = viewModel(saved).also {
        advanceUntilIdle()
        it.open(id)
    }

    @Test
    fun `a failed first read says so and Retry reads again`() = runTest(dispatcher) {
        coEvery { repository.fetchRequests("user-1") } returnsMany
            listOf(Result.failure(IOException("x")), Result.success(emptyList()))
        val vm = viewModel()
        advanceUntilIdle()
        assertEquals(SupportRequestsState.Load.FAILED, vm.state.value.load)
        vm.refresh(userAsked = true)
        assertEquals(SupportRequestsState.Load.LOADING, vm.state.value.load)
        advanceUntilIdle()
        assertEquals(SupportRequestsState.Load.READY, vm.state.value.load)
        assertTrue(vm.state.value.requests.isEmpty())
    }

    @Test
    fun `a failed refresh keeps the list and only speaks when it was asked for`() = runTest(dispatcher) {
        val vm = viewModel()
        advanceUntilIdle()
        coEvery { repository.fetchRequests(any()) } returns Result.failure(IOException("x"))
        vm.onResume()
        advanceUntilIdle()
        assertFalse(vm.state.value.refreshFailed)
        vm.refresh(userAsked = true)
        assertTrue(vm.state.value.isRefreshing)
        advanceUntilIdle()
        assertTrue(vm.state.value.refreshFailed)
        assertEquals(2, vm.state.value.requests.size)
    }

    @Test
    fun `resuming during the first read doesn't start a second one`() = runTest(dispatcher) {
        val vm = viewModel()
        vm.onResume()
        advanceUntilIdle()
        vm.onResume()
        advanceUntilIdle()
        coVerify(exactly = 2) { repository.fetchRequests("user-1") }
    }

    @Test
    fun `a sent reply is in the thread even if the next read fails`() = runTest(dispatcher) {
        val vm = opened("t1")
        coEvery { repository.fetchRequests(any()) } returns Result.failure(IOException("x"))
        vm.setDraft("  Thanks  ")
        vm.sendReply()
        assertTrue(vm.state.value.draft.isSending)
        advanceUntilIdle()

        coVerify(exactly = 1) { repository.reply("t1", any(), "Thanks") }
        assertEquals("Thanks", vm.state.value.open!!.messages.last().body)
        assertEquals(ReplyDraft(sent = true), vm.state.value.draft)
    }

    @Test
    fun `a failed send keeps the text, and a retry reuses the message id`() = runTest(dispatcher) {
        val ids = mutableListOf<String>()
        coEvery { repository.reply(any(), capture(ids), any()) } returns Result.failure(IOException("x"))
        val vm = opened("t1")
        vm.setDraft("Still broken")
        vm.sendReply()
        advanceUntilIdle()
        assertTrue(vm.state.value.draft.sendFailed)
        assertEquals("Still broken", vm.state.value.draft.text)
        assertEquals(1, vm.state.value.open!!.messages.size)

        vm.sendReply()
        advanceUntilIdle()
        assertEquals(ids[0], ids[1])

        // Different words are a different message.
        vm.setDraft("Still broken today")
        vm.sendReply()
        advanceUntilIdle()
        assertTrue(ids[2] != ids[0])
    }

    @Test
    fun `an empty or over-long reply isn't sent, and nothing is cut`() = runTest(dispatcher) {
        val vm = opened("t1")
        vm.setDraft("   ")
        vm.sendReply()
        val long = "a".repeat(SupportRequest.MAX_REPLY_LENGTH + 1)
        vm.setDraft(long)
        vm.sendReply()
        advanceUntilIdle()
        assertEquals(long, vm.state.value.draft.text)
        assertTrue(vm.state.value.draft.isTooLong)
        coVerify(exactly = 0) { repository.reply(any(), any(), any()) }

        vm.setDraft(long.drop(1))
        assertTrue(vm.state.value.draft.canSend)
    }

    @Test
    fun `each request keeps its own draft`() = runTest(dispatcher) {
        val vm = opened("t1")
        vm.setDraft("for one")
        vm.open("t2")
        assertEquals("", vm.state.value.draft.text)
        vm.open("t1")
        assertEquals("for one", vm.state.value.draft.text)
    }

    @Test
    fun `a draft survives the process, but not a change of account`() = runTest(dispatcher) {
        val saved = SavedStateHandle()
        opened("t1", saved).setDraft("half written")

        val restored = viewModel(saved)
        advanceUntilIdle()
        assertEquals("t1", restored.state.value.openId)
        assertEquals("half written", restored.state.value.draft.text)

        session.value = signedIn("user-2")
        advanceUntilIdle()
        assertNull(restored.state.value.openId)
        assertTrue(restored.state.value.drafts.isEmpty())
        coVerify { repository.fetchRequests("user-2") }
    }

    @Test
    fun `the last account's late answer is dropped`() = runTest(dispatcher) {
        val late = CompletableDeferred<Result<List<SupportRequest>>>()
        coEvery { repository.fetchRequests("user-1") } coAnswers { late.await() }
        val vm = viewModel()
        runCurrent()
        session.value = SessionStatus.NotAuthenticated(isSignOut = true)
        advanceUntilIdle()
        late.complete(Result.success(listOf(request)))
        advanceUntilIdle()
        assertTrue(vm.state.value.isSignedOut)
        assertTrue(vm.state.value.requests.isEmpty())
    }

    @Test
    fun `a request that left the list is explained, not blank`() = runTest(dispatcher) {
        val vm = opened("t1")
        coEvery { repository.fetchRequests(any()) } returns Result.success(listOf(resolved))
        vm.refresh()
        advanceUntilIdle()
        assertNull(vm.state.value.open)
        assertTrue(vm.state.value.openIsGone)
    }

    // MARK: - Rating

    @Test
    fun `only a resolved, unrated request asks for a rating`() = runTest(dispatcher) {
        val vm = opened("t1")
        assertFalse(vm.state.value.showsRating)
        vm.open("t2")
        assertTrue(vm.state.value.showsRating)
        assertFalse(vm.state.value.rating.canSubmit, "no score picked yet")
    }

    @Test
    fun `a low score reopens the request and the comment box stays`() = runTest(dispatcher) {
        coEvery { repository.rate("t2", 1, null) } returns Result.success(SupportRatingResult(reEscalated = true))
        coEvery { repository.rate("t2", 1, "Never fixed") } returns
            Result.success(SupportRatingResult(alreadyRated = true, commentSaved = true))
        val vm = opened("t2")
        coEvery { repository.fetchRequests(any()) } returns
            Result.success(listOf(resolved.copy(status = "escalated", csatScore = 1)))
        vm.setScore(1)
        vm.submitRating()
        advanceUntilIdle()

        assertTrue(vm.state.value.showsRating)
        assertEquals("Thanks. You rated this 1 out of 5.", vm.state.value.rating.statusText)
        assertFalse(vm.state.value.rating.canSubmit, "nothing left to send without a comment")

        vm.setComment("Never fixed")
        vm.submitRating()
        advanceUntilIdle()
        assertEquals("Thanks. We have your rating and your comment.", vm.state.value.rating.statusText)
        assertTrue(vm.state.value.rating.result!!.reEscalated)
    }

    @Test
    fun `a comment on a request that already has one is not claimed as saved`() = runTest(dispatcher) {
        coEvery { repository.rate(any(), any(), any()) } returns Result.success(SupportRatingResult(alreadyRated = true))
        val vm = opened("t2")
        vm.setScore(5)
        vm.setComment("Great")
        vm.submitRating()
        advanceUntilIdle()
        assertEquals(RatingForm.CommentState.REFUSED, vm.state.value.rating.commentState)
    }

    @Test
    fun `a refused rating keeps the form and says why`() = runTest(dispatcher) {
        coEvery { repository.rate(any(), any(), any()) } returns Result.failure(SupportRatingException("Because."))
        val vm = opened("t2")
        vm.setScore(4)
        vm.submitRating()
        advanceUntilIdle()
        assertEquals("Because.", vm.state.value.rating.error)
        assertEquals(4, vm.state.value.rating.score)
        assertTrue(vm.state.value.rating.canSubmit)
    }
}

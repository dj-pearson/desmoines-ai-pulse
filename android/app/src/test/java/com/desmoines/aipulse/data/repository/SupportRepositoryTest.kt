package com.desmoines.aipulse.data.repository

import com.desmoines.aipulse.data.model.SupportRequest
import com.desmoines.aipulse.data.remote.AccountFunctions
import com.desmoines.aipulse.testing.FakeSupabase
import com.desmoines.aipulse.testing.FakeSupabase.Response
import com.desmoines.aipulse.util.userMessage
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class SupportRepositoryTest {

    private fun repository(fake: FakeSupabase) = SupportRepositoryImpl(fake.client, AccountFunctions(fake.client))

    private fun message(id: String, sender: String, minute: Int, metadata: String = "null") =
        """{"id":"$id","sender":"$sender","body":"$id body","metadata":$metadata,"created_at":"2026-03-01T15:${minute}:00+00:00"}"""

    private fun ticket(vararg messages: String, status: String = "awaiting_user", subject: String = "\"Contact: billing\"") =
        """[{"id":"t1","subject":$subject,"body":"Where is my refund?","status":"$status","csat_score":null,
            "created_at":"2026-03-01T15:00:00+00:00","messages":[${messages.joinToString(",")}]}]"""

    private suspend fun fetch(rows: String): SupportRequest =
        repository(FakeSupabase { Response(body = rows) }).fetchRequests("user-1").getOrThrow().single()

    @Test
    fun `asks for this account's own requests and leaves out merged ones`() = runTest {
        val fake = FakeSupabase { Response(body = "[]") }
        repository(fake).fetchRequests("user-1").getOrThrow()
        val query = fake.sent("GET", "/support_tickets").single().url.parameters
        assertEquals("eq.user-1", query["user_id"])
        assertEquals("is.null", query["merged_into"])
        assertEquals("50", query["limit"])
        assertTrue("messages:support_messages(" in query["select"].orEmpty())
    }

    @Test
    fun `system, internal and draft messages are never shown, and the rest are oldest first`() = runTest {
        val request = fetch(
            ticket(
                message("reply", "admin", 30),
                message("prompt", "system", 31),
                message("note", "admin", 32, """{"internal":true}"""),
                message("unsent", "agent", 33, """{"draft":true}"""),
                message("sent", "agent", 20, """{"draft":false,"model":"x"}"""),
                message("question", "user", 10, """{"name":"Ada"}"""),
            ),
        )
        assertEquals(listOf("question", "sent", "reply"), request.messages.map { it.id })
        assertEquals(listOf("You", "Support assistant", "Des Moines Insider"), request.messages.map { it.senderName })
        assertEquals("We replied", request.statusText)
        assertEquals("Last reply Mar 1, 9:30 AM CT", request.activityText)
        assertEquals("billing", request.title)
    }

    @Test
    fun `a hidden note isn't a reply, and a ticket with no stored question still shows it`() = runTest {
        val request = fetch(ticket(message("note", "admin", 32, """{"internal":true}"""), subject = "null"))
        assertEquals("We have it", request.statusText)
        assertEquals("Sent Mar 1, 9:00 AM CT, no reply yet", request.activityText)
        assertEquals(listOf("Where is my refund?"), request.conversation.map { it.body })
        assertEquals("Support request", request.title)
    }

    @Test
    fun `a reply sends what the insert policy accepts and nothing else`() = runTest {
        val fake = FakeSupabase { Response(201, "") }
        assertTrue(repository(fake).reply("t1", "m1", "Still broken").isSuccess)
        val body = fake.sent("POST", "/support_messages").single().body
        assertEquals("""[{"id":"m1","ticket_id":"t1","sender":"user","body":"Still broken"}]""", body)
    }

    @Test
    fun `a reply that already arrived counts as sent, any other refusal doesn't`() = runTest {
        val duplicate = FakeSupabase { Response(409, """{"code":"23505","message":"duplicate key"}""") }
        assertTrue(repository(duplicate).reply("t1", "m1", "hi").isSuccess)
        val refused = FakeSupabase { Response(403, """{"code":"42501","message":"row-level security"}""") }
        assertTrue(repository(refused).reply("t1", "m1", "hi").isFailure)
    }

    @Test
    fun `a rating leaves out an empty comment and reads the answer`() = runTest {
        val fake = FakeSupabase { Response(body = """{"ok":true,"score":2,"reEscalated":true}""") }
        val answer = repository(fake).rate("t1", 2, comment = null).getOrThrow()
        assertTrue(answer.reEscalated)
        assertFalse(answer.alreadyRated)
        assertEquals("""{"ticketId":"t1","score":2}""", fake.sent("POST", "/support-csat-submit").single().body)
    }

    @Test
    fun `each refused rating says why`() = runTest {
        suspend fun said(status: Int) =
            repository(FakeSupabase { Response(status, """{"error":"internal words"}""") }).rate("t1", 5, "x")
                .exceptionOrNull()!!.userMessage("fallback")
        assertTrue("different account" in said(403))
        assertTrue("couldn't find" in said(404))
        assertTrue("Wait a few minutes" in said(429))
        assertEquals(SupportRepositoryImpl.RATING_FAILED_MESSAGE, said(500))
    }
}

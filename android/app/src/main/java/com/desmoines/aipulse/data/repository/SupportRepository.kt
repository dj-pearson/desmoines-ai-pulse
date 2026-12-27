package com.desmoines.aipulse.data.repository

import com.desmoines.aipulse.data.model.SupportMessage
import com.desmoines.aipulse.data.model.SupportRatingResult
import com.desmoines.aipulse.data.model.SupportRequest
import com.desmoines.aipulse.data.remote.AccountFunctions
import com.desmoines.aipulse.data.remote.AuthException
import com.desmoines.aipulse.data.remote.SignUpOutcome
import com.desmoines.aipulse.util.AppLogger
import com.desmoines.aipulse.util.SafeErrorText
import com.desmoines.aipulse.util.UserFacingError
import com.desmoines.aipulse.util.suspendRunCatching
import io.github.jan.supabase.SupabaseClient
import io.github.jan.supabase.postgrest.from
import io.github.jan.supabase.postgrest.query.Columns
import io.github.jan.supabase.postgrest.query.Order
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** The signed-in person's own support tickets: the thread, a reply, a rating. */
interface SupportRepository {
    /** Newest first, each with only the messages its owner may see. */
    suspend fun fetchRequests(userId: String): Result<List<SupportRequest>>

    /** Add a reply. Sending the same [messageId] again after a lost answer adds nothing. */
    suspend fun reply(ticketId: String, messageId: String, body: String): Result<Unit>

    suspend fun rate(ticketId: String, score: Int, comment: String?): Result<SupportRatingResult>
}

/** Why a rating was refused, in words for the person who gave it. */
class SupportRatingException(override val userMessage: String) : Exception(userMessage), UserFacingError

@Singleton
class SupportRepositoryImpl @Inject constructor(
    private val supabaseClient: SupabaseClient?,
    private val functions: AccountFunctions,
) : SupportRepository {

    private val json = Json { ignoreUnknownKeys = true }

    private fun db(): SupabaseClient = supabaseClient ?: throw AuthException.NotConfigured

    override suspend fun fetchRequests(userId: String): Result<List<SupportRequest>> = suspendRunCatching {
        db().from("support_tickets").select(Columns.raw(COLUMNS)) {
            filter {
                // As well as by RLS: an admin's session can read everybody's.
                eq("user_id", userId)
                // A merged ticket's messages moved to the one it was merged
                // into, so it would show as an empty duplicate.
                exact("merged_into", null)
            }
            order("created_at", Order.DESCENDING)
            limit(MAX_REQUESTS)
        }.decodeList<SupportRequest>().map { it.forOwner() }
    }.onFailure { AppLogger.network.warning("Read support requests failed: ${SafeErrorText.describe(it)}") }

    override suspend fun reply(ticketId: String, messageId: String, body: String): Result<Unit> {
        // No metadata key: the policy refuses a row that has any.
        val row = buildJsonObject {
            put("id", messageId)
            put("ticket_id", ticketId)
            put("sender", SupportMessage.SENDER_USER)
            put("body", body)
        }
        val result = suspendRunCatching<Unit> { db().from("support_messages").insert(row) }
        // The first attempt got there and its answer didn't come back.
        if (result.exceptionOrNull()?.let(SignUpOutcome::isUniqueViolation) == true) return Result.success(Unit)
        return result.onFailure { AppLogger.network.warning("Send support reply failed: ${SafeErrorText.describe(it)}") }
    }

    override suspend fun rate(ticketId: String, score: Int, comment: String?): Result<SupportRatingResult> =
        suspendRunCatching {
            val response = functions.invoke(
                "support-csat-submit",
                buildJsonObject {
                    put("ticketId", ticketId)
                    put("score", score)
                    comment?.let { put("comment", it) }
                },
            )
            if (!response.isSuccess) {
                AppLogger.network.warning("support-csat-submit answered ${response.status}")
                throw SupportRatingException(
                    when (response.status) {
                        403 -> "This request belongs to a different account. Sign in with that one to rate it."
                        404 -> "We couldn't find that support request."
                        429 -> "Too many tries. Wait a few minutes and try again."
                        else -> RATING_FAILED_MESSAGE
                    },
                )
            }
            json.decodeFromString(SupportRatingResult.serializer(), response.body)
        }

    companion object {
        const val RATING_FAILED_MESSAGE = "That didn't save. Please try again."

        private const val MAX_REQUESTS = 50L
        private const val COLUMNS =
            "id, subject, body, status, created_at, csat_score, " +
                "messages:support_messages(id, sender, body, metadata, created_at)"
    }
}

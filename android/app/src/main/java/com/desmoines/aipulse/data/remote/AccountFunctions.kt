package com.desmoines.aipulse.data.remote

import io.github.jan.supabase.SupabaseClient
import io.github.jan.supabase.exceptions.RestException
import io.github.jan.supabase.functions.functions
import io.ktor.client.statement.bodyAsText
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.JsonObject
import javax.inject.Inject
import javax.inject.Singleton

/** What an edge function answered, whatever the status. */
data class FunctionResponse(val status: Int, val body: String) {
    val isSuccess: Boolean get() = status in 200..299
}

/**
 * Calls the account edge functions (delete-user-account, export-user-data,
 * send-security-notification) and hands back status and body for every answer.
 *
 * supabase-kt 3.1.1 throws a RestException for a non-2xx, so callers that read
 * `response.status` never saw one: a 409 that said "cancel your subscription
 * first" surfaced as the exception's own message. Only a call that got no
 * answer throws from here.
 */
@Singleton
class AccountFunctions @Inject constructor(
    private val supabaseClient: SupabaseClient?,
) {

    suspend fun invoke(name: String, body: JsonObject? = null): FunctionResponse {
        val client = supabaseClient ?: throw AuthException.NotConfigured
        return try {
            val response = if (body == null) client.functions(name) else client.functions(name, body = body)
            FunctionResponse(response.status.value, response.bodyAsText())
        } catch (error: RestException) {
            FunctionResponse(error.statusCode, bodyOf(error))
        }
    }

    // supabase-kt has already read the body into `error` for these; the
    // response is asked first because that is where a body belongs.
    private suspend fun bodyOf(error: RestException): String =
        try {
            error.response.bodyAsText().ifEmpty { error.error }
        } catch (cancellation: CancellationException) {
            throw cancellation
        } catch (_: Exception) {
            error.error
        }
}

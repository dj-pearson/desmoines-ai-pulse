package com.desmoines.aipulse.util

import io.github.jan.supabase.auth.exception.AuthRestException
import io.github.jan.supabase.exceptions.RestException
import io.github.jan.supabase.postgrest.exception.PostgrestRestException
import java.io.IOException

/**
 * Error text that is safe to log, upload or paste into a support email.
 *
 * supabase-kt builds RestException.message from the request that failed: the
 * URL, every request header (so the Authorization header with a live bearer
 * token, and the apikey) and the method. That string was reaching error
 * dialogs, logcat at warning level and the crash uploader. Nothing outside this
 * file should read a RestException's message.
 */
object SafeErrorText {

    /** Class, machine code and HTTP status for a server answer; class alone for a network failure. */
    fun describe(error: Throwable): String {
        val name = error::class.java.simpleName.ifEmpty { "Throwable" }
        return when (error) {
            is RestException -> buildString {
                append(name)
                codeOf(error)?.let { append(" code=").append(it) }
                append(" status=").append(error.statusCode)
            }
            // HttpRequestException and ktor's timeouts put the URL, with its
            // filters and so a user id, in the message.
            is IOException -> name
            else -> error.message?.takeIf { it.isNotBlank() }?.let { "$name: ${redact(it)}" } ?: name
        }
    }

    /**
     * The machine code a RestException carries, or null. Only a string shaped
     * like a code counts: for an edge function supabase-kt puts the whole
     * response body in `error`.
     */
    fun codeOf(error: RestException): String? {
        val raw = when (error) {
            is PostgrestRestException -> error.code
            is AuthRestException -> error.error
            else -> error.error
        }
        return raw?.trim()?.takeIf { CODE_SHAPE.matches(it) }
    }

    /** Drops request headers and anything shaped like a token from free text. */
    fun redact(text: String): String =
        text.replace(HEADERS_LINE, "Headers: [removed]")
            .replace(BEARER, "[token removed]")
            .replace(JWT, "[token removed]")
            .replace(API_KEY, "[key removed]")

    /** Whether [error] or anything in its cause chain came from supabase-kt with a request attached. */
    fun carriesRequest(error: Throwable): Boolean =
        generateSequence(error) { it.cause }.take(MAX_CAUSES).any { it is RestException }

    private const val MAX_CAUSES = 10
    private val CODE_SHAPE = Regex("[A-Za-z0-9_]{2,64}")
    private val HEADERS_LINE = Regex("(?i)headers:.*")
    private val BEARER = Regex("(?i)bearer\\s+[^\\s,\\]]+")
    private val JWT = Regex("eyJ[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+(?:\\.[A-Za-z0-9_-]*)?")
    private val API_KEY = Regex("(?i)\\bapikey\\b\\s*[=:]\\s*\\[?[^\\s,\\]]+\\]?")
}

package com.desmoines.aipulse.data.repository

import com.desmoines.aipulse.data.model.LatLng
import com.desmoines.aipulse.util.AppLogger
import com.desmoines.aipulse.util.ConsentService
import com.desmoines.aipulse.util.SafeErrorText
import io.github.jan.supabase.SupabaseClient
import io.github.jan.supabase.exceptions.RestException
import io.github.jan.supabase.functions.functions
import io.ktor.client.statement.bodyAsText
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject
import javax.inject.Inject
import javax.inject.Singleton

/** A single chat turn sent to / echoed by the discover-chat function. */
@Serializable
data class DiscoverChatMessage(
    val role: String, // "user" | "assistant"
    val content: String,
)

/** One AI recommendation returned by discover-chat. */
@Serializable
data class DiscoverPick(
    val itemType: String, // "event" | "restaurant" | "attraction"
    val itemId: String,
    val reason: String = "",
)

/**
 * Remaining Ask Pulse messages for today.
 *
 * The server sends EITHER an Int or the literal string "unlimited" for the same
 * field, depending on tier (XPLAT-009). That is why this needs a custom
 * serializer rather than a field: a decoder that handles one shape throws for
 * exactly one tier, and it would be the paying one.
 */
@Serializable(with = RemainingValueSerializer::class)
sealed interface RemainingValue {
    data object Unlimited : RemainingValue
    data class Count(val value: Int) : RemainingValue

    /** What the UI shows. Mirrors iOS RemainingValue.displayString verbatim. */
    val displayString: String
        get() = when (this) {
            is Unlimited -> "unlimited"
            is Count -> "$value left today"
        }
}

object RemainingValueSerializer : KSerializer<RemainingValue> {
    override val descriptor: SerialDescriptor =
        PrimitiveSerialDescriptor("RemainingValue", PrimitiveKind.STRING)

    override fun deserialize(decoder: Decoder): RemainingValue {
        val element = (decoder as JsonDecoder).decodeJsonElement()
        val primitive = element as? JsonPrimitive ?: return RemainingValue.Count(0)
        primitive.intOrNull?.let { return RemainingValue.Count(it) }
        // Anything non-numeric that is not "unlimited" is unrecognised, and
        // reporting a made-up number would be worse than reporting none - so it
        // falls to zero, which the UI renders as "0 left today".
        return if (primitive.content == "unlimited") RemainingValue.Unlimited else RemainingValue.Count(0)
    }

    override fun serialize(encoder: Encoder, value: RemainingValue) {
        when (value) {
            is RemainingValue.Unlimited -> encoder.encodeString("unlimited")
            is RemainingValue.Count -> encoder.encodeInt(value.value)
        }
    }
}

/** Quota block from discover-chat. */
@Serializable
data class AskPulseUsage(
    val remaining: RemainingValue,
    val tier: String = "",
)

/**
 * Parsed discover-chat response.
 *
 * `usage` used to be dropped on the floor under a comment saying unknown keys
 * are ignored, so Android users learned about the daily limit by hitting it -
 * the 429 was the entire UI for it (XPLAT-009 AC3). It is optional because an
 * older function version may not send it.
 */
@Serializable
data class DiscoverChatResponse(
    val picks: List<DiscoverPick> = emptyList(),
    val followUpSuggestions: List<String> = emptyList(),
    val usage: AskPulseUsage? = null,
)

/** Raised when the server returns HTTP 429 (daily Ask Pulse quota exhausted). */
class QuotaExceededException(message: String = "Daily Ask Pulse limit reached") : Exception(message)

/**
 * Backs the Ask Pulse conversational discovery surface. Mirrors iOS AskPulseService.swift.
 * Calls the shared `discover-chat` edge function.
 *
 * [location] is dropped unless ConsentService.locationConsent is on. A caller
 * that wants to pass one should check that flag before asking LocationService
 * for a fix, so consent off means no fix is taken, not just none is sent.
 */
interface AskPulseRepository {
    suspend fun discover(
        messages: List<DiscoverChatMessage>,
        location: LatLng? = null,
    ): Result<DiscoverChatResponse>
}

/**
 * The discover-chat request body.
 *
 * `userLocation` goes out only when the user has location consent on. Before
 * this, any non-null fix was sent and nothing outside Settings read the toggle,
 * so it controlled nothing (AND-OVH-002). Omitting the key is the same shape the
 * function already gets when there is no fix, so the contract is unchanged.
 *
 * Built with buildJsonObject (proven, unambiguous - matches BillingService).
 */
internal fun buildDiscoverChatPayload(
    messages: List<DiscoverChatMessage>,
    location: LatLng?,
    locationConsent: Boolean,
): JsonObject = buildJsonObject {
    putJsonArray("messages") {
        messages.forEach { message ->
            addJsonObject {
                put("role", message.role)
                put("content", message.content)
            }
        }
    }
    if (locationConsent && location != null) {
        putJsonObject("userLocation") {
            put("latitude", location.latitude)
            put("longitude", location.longitude)
        }
    }
}

@Singleton
class AskPulseRepositoryImpl @Inject constructor(
    private val supabaseClient: SupabaseClient?,
    private val json: Json,
    private val consentService: ConsentService,
) : AskPulseRepository {

    override suspend fun discover(
        messages: List<DiscoverChatMessage>,
        location: LatLng?,
    ): Result<DiscoverChatResponse> {
        val client = supabaseClient
            ?: return Result.failure(IllegalStateException("Supabase client is not configured."))
        return try {
            val payload = buildDiscoverChatPayload(
                messages = messages,
                location = location,
                locationConsent = consentService.locationConsent.value,
            )
            val response = client.functions("discover-chat", body = payload)
            val status = response.status.value
            when {
                status == 429 -> Result.failure(QuotaExceededException())
                status !in 200..299 -> Result.failure(IllegalStateException("discover-chat failed ($status)"))
                else -> {
                    val body = response.bodyAsText()
                    Result.success(json.decodeFromString(DiscoverChatResponse.serializer(), body))
                }
            }
        } catch (error: Exception) {
            AppLogger.network.warning("discover-chat failed: ${SafeErrorText.describe(error)}")
            if (isQuotaError(error)) Result.failure(QuotaExceededException()) else Result.failure(error)
        }
    }

    /** supabase-kt throws on a non-2xx, with the function's body in `error`. */
    private fun isQuotaError(error: Throwable): Boolean {
        if (error !is RestException) return false
        val said = error.error.lowercase()
        return error.statusCode == 429 || "limit reached" in said || "too many" in said
    }
}

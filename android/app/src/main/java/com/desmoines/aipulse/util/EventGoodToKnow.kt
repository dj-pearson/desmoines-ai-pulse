package com.desmoines.aipulse.util

import com.desmoines.aipulse.data.model.Event
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

data class EventFaq(val question: String, val answer: String)

/**
 * The detail content the row already carries: the AI write-up when it isn't
 * already the description, geo_key_facts and geo_faq. iOS
 * EventDetailGoodToKnow. The two columns are read leniently, entry by entry, so
 * one odd value costs that entry and never the event.
 */
data class EventGoodToKnow(
    val insiderTake: String?,
    val keyFacts: List<String>,
    val faq: List<EventFaq>,
) {
    val isEmpty: Boolean get() = insiderTake == null && keyFacts.isEmpty() && faq.isEmpty()

    companion object {
        fun from(event: Event): EventGoodToKnow = EventGoodToKnow(
            insiderTake = event.aiWriteup?.trim()
                ?.takeIf { take -> AiText.plain(take).let { it.isNotEmpty() && it != event.plainDescription } },
            keyFacts = entries(event.geoKeyFacts).mapNotNull(::text),
            faq = entries(event.geoFaq).mapNotNull { entry ->
                val item = entry as? JsonObject ?: return@mapNotNull null
                val question = text(item["question"]) ?: return@mapNotNull null
                val answer = text(item["answer"]) ?: return@mapNotNull null
                EventFaq(question, answer)
            },
        )

        private fun entries(value: JsonElement?): List<JsonElement> = (value as? JsonArray).orEmpty()

        private fun text(value: JsonElement?): String? =
            (value as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }
    }
}

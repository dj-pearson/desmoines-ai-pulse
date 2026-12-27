package com.desmoines.aipulse.data.model

import com.desmoines.aipulse.util.HoursTrust
import java.time.Instant

/** A restaurant's own guide text, drafted with AI and free to read. */
data class LocalDiningGuide(val summary: String?, val facts: List<String>) {

    companion object {
        const val MAX_FACTS = 6
        const val MAX_AGE_DAYS = 365L

        /** Null when there is nothing to show, the place is closed, or the text is over a year old. */
        fun from(restaurant: Restaurant, now: Instant): LocalDiningGuide? {
            if (restaurant.lifecycle.isClosed) return null
            if (HoursTrust.isOlderThanDays(restaurant.geoGeneratedAt, MAX_AGE_DAYS, now)) return null
            val summary = restaurant.geoSummary?.trim()?.takeIf { it.isNotEmpty() }
            val facts = restaurant.geoKeyFacts.orEmpty()
                .mapNotNull { it?.trim()?.takeIf(String::isNotEmpty) }
                .take(MAX_FACTS)
            return if (summary == null && facts.isEmpty()) null else LocalDiningGuide(summary, facts)
        }
    }
}

/**
 * The About text and where it came from. A description a model wrote is AI text
 * too, so a closed place does not show it (src/lib/restaurantCopy.ts).
 */
fun Restaurant.aboutText(): String? =
    description?.trim()?.takeIf { it.isNotEmpty() && !(lifecycle.isClosed && descriptionSource == "ai") }

/** The label beside About, or null when the source was never recorded. */
val Restaurant.aboutSource: String?
    get() = when (descriptionSource) {
        "google" -> "From Google"
        "restaurant" -> "From the restaurant"
        "editor" -> "From our editors"
        "ai" -> "AI-assisted"
        else -> null
    }

/** The AI writeup, under the same rules. Never shown as the plain description. */
fun Restaurant.currentWriteup(now: Instant): String? =
    aiWriteup?.trim()?.takeIf {
        it.isNotEmpty() && !lifecycle.isClosed &&
            !HoursTrust.isOlderThanDays(writeupGeneratedAt, LocalDiningGuide.MAX_AGE_DAYS, now)
    }

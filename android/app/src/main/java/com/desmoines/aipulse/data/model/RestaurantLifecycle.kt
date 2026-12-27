package com.desmoines.aipulse.data.model

import com.desmoines.aipulse.util.EventSlug
import com.desmoines.aipulse.util.HoursTrust
import java.time.Instant
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale

/**
 * Whether anyone can eat at a place at all, from our `status` and Google's
 * `business_status`. The same rule as src/lib/restaurantStatus.ts: closed for
 * good if either column says so, then closed for now, then not open yet.
 */
enum class RestaurantLifecycle {
    OPEN, OPENING, CLOSED_TEMPORARILY, CLOSED_PERMANENTLY;

    val isClosed: Boolean get() = this == CLOSED_TEMPORARILY || this == CLOSED_PERMANENTLY
}

val Restaurant.lifecycle: RestaurantLifecycle
    get() {
        val own = status?.trim()?.lowercase(Locale.US)
        val google = businessStatus?.trim()?.uppercase(Locale.US)
        return when {
            own in PERMANENTLY_CLOSED_STATUSES || google == "CLOSED_PERMANENTLY" -> RestaurantLifecycle.CLOSED_PERMANENTLY
            own == "temporarily_closed" || own == "closed_temporarily" || google == "CLOSED_TEMPORARILY" ->
                RestaurantLifecycle.CLOSED_TEMPORARILY
            own == "opening_soon" || own == "announced" || own == "coming_soon" -> RestaurantLifecycle.OPENING
            else -> RestaurantLifecycle.OPEN
        }
    }

/** `status` spellings that mean closed for good. The table's CHECK allows only the first; the rest are legacy. */
val PERMANENTLY_CLOSED_STATUSES: List<String> = listOf("closed", "permanently_closed", "closed_permanently")

private val YEAR = Regex("\\b(19|20)\\d{2}\\b")

/**
 * The one line for a place you cannot eat at: "Permanently closed",
 * "Temporarily closed", or its opening label. Null for an open place.
 */
fun Restaurant.lifecycleLabel(at: Instant): String? = when (lifecycle) {
    RestaurantLifecycle.OPEN -> null
    RestaurantLifecycle.CLOSED_PERMANENTLY -> "Permanently closed"
    RestaurantLifecycle.CLOSED_TEMPORARILY -> "Temporarily closed"
    RestaurantLifecycle.OPENING -> openingLabel(at.atZone(EventSlug.CENTRAL).toLocalDate())
}

/**
 * "Opens Oct 12", with the year when it is not [today]'s. Nothing clears an
 * opening status, so a date or year already behind us reads as announced and
 * not confirmed rather than as upcoming.
 */
fun Restaurant.openingLabel(today: LocalDate): String {
    openingDate?.let(EventSlug::centralDate)?.let { day ->
        val pattern = if (day.year == today.year) "MMM d" else "MMM d, yyyy"
        val text = day.format(DateTimeFormatter.ofPattern(pattern, Locale.US))
        return if (day.isBefore(today)) "Announced for $text, not confirmed" else "Opens $text"
    }
    val timeframe = openingTimeframe?.trim()?.takeIf { it.isNotEmpty() } ?: return "Opening soon"
    val year = YEAR.find(timeframe)?.value?.toInt()
    return when {
        year != null && year < today.year -> "Announced for $timeframe, not confirmed"
        timeframe.startsWith("open", ignoreCase = true) -> timeframe
        else -> "Opening $timeframe"
    }
}

/** A status line and what its dot may claim. The words never carry the colour. */
data class RestaurantStatusText(val text: String, val tone: Tone) {

    enum class Tone { OPEN, CLOSED, NEUTRAL }

    companion object {
        const val HOLIDAY_CARD = "Holiday hours, call ahead"
        const val UNKNOWN_HOURS = "Hours not listed, call ahead"

        /** The card's line, or null when there is nothing to say. */
        fun card(restaurant: Restaurant, at: Instant): RestaurantStatusText? {
            restaurant.lifecycleLabel(at)?.let { return RestaurantStatusText(it, lifecycleTone(restaurant)) }
            val status = restaurant.openStatus(at)
            val line = status.line ?: return null
            if (status.dependsOnToday && HoursTrust.holiday(at) != null) {
                return RestaurantStatusText(HOLIDAY_CARD, Tone.NEUTRAL)
            }
            return RestaurantStatusText(line, if (status.isOpen) Tone.OPEN else Tone.CLOSED)
        }

        /** The detail page's line for a place that is trading. */
        fun detail(restaurant: Restaurant, at: Instant): RestaurantStatusText {
            val status = restaurant.openStatus(at)
            val line = status.line ?: return RestaurantStatusText(UNKNOWN_HOURS, Tone.NEUTRAL)
            val holiday = HoursTrust.holiday(at).takeIf { status.dependsOnToday }
                ?: return RestaurantStatusText(line, if (status.isOpen) Tone.OPEN else Tone.CLOSED)
            val usual = line.replaceFirstChar { it.lowercase(Locale.US) }
            return RestaurantStatusText(
                "Usual hours: $usual. $holiday hours not confirmed, call ahead.",
                Tone.NEUTRAL,
            )
        }

        /** Open now, or due to open later today: what a holiday can make wrong. */
        private val OpenStatus.dependsOnToday: Boolean
            get() = isOpen || (this is OpenStatus.Closed && opensLaterToday)

        private fun lifecycleTone(restaurant: Restaurant): Tone =
            if (restaurant.lifecycle.isClosed) Tone.CLOSED else Tone.NEUTRAL
    }
}

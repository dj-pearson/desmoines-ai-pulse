package com.desmoines.aipulse.util

import com.desmoines.aipulse.data.model.Event
import com.desmoines.aipulse.data.model.LatLng
import com.desmoines.aipulse.data.model.OpenStatus
import com.desmoines.aipulse.data.model.Restaurant
import com.desmoines.aipulse.data.remote.EventsRemoteDataSource
import java.time.Duration
import java.time.Instant
import java.time.format.DateTimeFormatter
import java.util.Locale

/**
 * Restaurants near the venue that are open for dinner before an evening show.
 * A port of pickDinnerBeforeShow (src/lib/tonightPairings.ts) and the web event
 * page's evening rule. The numbers are the web's; androidDinnerParity.test.ts
 * fails when they differ.
 */
object DinnerBeforeShow {

    const val PAIR_MAX_MILES = 1.5
    const val DINNER_LEAD_MINUTES = 90L
    const val EVENING_START_HOUR = 16
    const val MAX_PICKS = 3

    private const val METERS_PER_MILE = 1609.34

    data class Pick(val restaurant: Restaurant, val distanceMiles: Double)

    /** A venue and the time dinner would start there. */
    data class Slot(val venue: LatLng, val startsAt: Instant, val dinnerAt: Instant)

    /**
     * When dinner would be, or null when advice makes no sense: no announced
     * time or place, a daytime event, one that is over or called off, or a
     * dinner time that has passed.
     */
    fun slot(event: Event, now: Instant): Slot? {
        if (event.status.isCalledOff || EventPastState.isPast(event, now) || !event.hasSpecificTime) return null
        val venue = event.coordinate ?: return null
        val startsAt = event.parsedDate?.toInstant() ?: return null
        if (startsAt.atZone(EventSlug.CENTRAL).hour < EVENING_START_HOUR) return null
        val dinnerAt = startsAt.minus(Duration.ofMinutes(DINNER_LEAD_MINUTES))
        return if (dinnerAt.isAfter(now)) Slot(venue, startsAt, dinnerAt) else null
    }

    /**
     * Up to [MAX_PICKS] within [PAIR_MAX_MILES], nearest first. Open means open:
     * a place shutting within the hour is no dinner, and hours nobody knows are
     * not a claim to print.
     */
    fun pick(slot: Slot, restaurants: List<Restaurant>, now: Instant): List<Pick> = restaurants
        .distinctBy { it.id }
        .mapNotNull { restaurant ->
            val at = restaurant.coordinate ?: return@mapNotNull null
            val meters = EventsRemoteDataSource.haversineDistance(
                slot.venue.latitude, slot.venue.longitude, at.latitude, at.longitude,
            )
            Pick(restaurant, meters / METERS_PER_MILE)
        }
        .filter { it.distanceMiles <= PAIR_MAX_MILES }
        .filter { it.restaurant.openStatus(slot.dinnerAt) is OpenStatus.Open && !opensLater(it.restaurant, now) }
        .sortedBy { it.distanceMiles }
        .take(MAX_PICKS)

    /** Announced, with an opening date still ahead. */
    private fun opensLater(restaurant: Restaurant, now: Instant): Boolean =
        restaurant.openingDate?.let { Event.parseTimestamp(it) }?.toInstant()?.isAfter(now) == true

    private val CLOCK: DateTimeFormatter = DateTimeFormatter.ofPattern("h:mm a", UiFormatLocale)

    private fun clock(at: Instant): String = at.atZone(EventSlug.CENTRAL).format(CLOCK)

    fun explanation(slot: Slot): String =
        "Open at ${clock(slot.dinnerAt)} CT, $DINNER_LEAD_MINUTES minutes before the ${clock(slot.startsAt)} start. " +
            "Straight-line distance from the venue."

    fun distanceLabel(miles: Double): String =
        if (miles < 0.1) "under 0.1 mi" else String.format(Locale.US, "%.1f mi", miles)
}

/** What event detail shows: the picks and the dinner slot they are open for. */
data class DinnerPlan(val slot: DinnerBeforeShow.Slot, val picks: List<DinnerBeforeShow.Pick>)

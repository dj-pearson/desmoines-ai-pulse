package com.desmoines.aipulse.data.model

import com.desmoines.aipulse.util.EventSlug
import com.desmoines.aipulse.util.SafeLinkLauncher
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import java.net.URI
import java.time.Instant
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale

private val DAY: DateTimeFormatter = DateTimeFormatter.ofPattern("MMM d", Locale.US)
private val DAY_AND_YEAR: DateTimeFormatter = DateTimeFormatter.ofPattern("MMM d, yyyy", Locale.US)

/** What a ledger entry says happened. [label] is the filter chip. */
enum class LedgerKind(val wire: String, val label: String) {
    OPENED("opened", "Opened"),
    CLOSED("closed", "Closed"),
    ANNOUNCED("announced", "Coming"),
}

/**
 * One row of the `restaurant_ledger` function: a place announced, opened or
 * closed, with what its date means ([dateBasis]) and where it came from.
 */
@Serializable
data class LedgerEntry(
    @SerialName("entry_id") val entryId: String,
    @SerialName("kind") val rawKind: String,
    /** Null for an announcement that has no listing here yet. */
    @SerialName("restaurant_id") val restaurantId: String? = null,
    val name: String,
    val cuisine: String? = null,
    val city: String? = null,
    val location: String? = null,
    val latitude: Double? = null,
    val longitude: Double? = null,
    @SerialName("event_date") val eventDate: String? = null,
    @SerialName("expected_timeframe") val expectedTimeframe: String? = null,
    @SerialName("date_basis") val dateBasis: String = "",
    @SerialName("source_url") val sourceUrl: String? = null,
) {
    /** Null for a kind this build doesn't know, which is left out rather than guessed at. */
    val kind: LedgerKind? get() = LedgerKind.entries.firstOrNull { it.wire == rawKind }

    /** A place that goes from announced to open is news again. */
    val key: String get() = "$entryId:$rawKind"

    val day: LocalDate? get() = eventDate?.let(EventSlug::centralDate)

    /**
     * What happened and when, in the words the website uses, claiming no more
     * than the row knows. A closure's date is the day it was marked, and
     * Google's "open" is the day it was first seen open; both can be later than
     * the event. The year is left off when it is [today]'s, a Central date.
     */
    fun dateText(today: LocalDate): String {
        val date = day?.let { it.format(if (it.year == today.year) DAY else DAY_AND_YEAR) }
        return when (kind) {
            LedgerKind.OPENED -> when {
                dateBasis == "google_open" -> date?.let { "Open by $it" } ?: "Open"
                else -> date?.let { "Opened $it" } ?: "Opened"
            }
            LedgerKind.CLOSED -> date?.let { "Marked closed $it" } ?: "Closed"
            LedgerKind.ANNOUNCED ->
                (date ?: expectedTimeframe?.trim()?.takeIf { it.isNotEmpty() })?.let { "Opening $it" } ?: "Announced"
            null -> ""
        }
    }

    /** The page behind the entry, when it can be opened. */
    val sourceLink: String? get() = sourceUrl?.trim()?.takeIf(SafeLinkLauncher::isSafeWebUrl)

    /** "Google Maps", a site's host, or null when there is nothing to cite. */
    val sourceText: String?
        get() {
            if (dateBasis == "google_open" || dateBasis == "google_closed") return "Google Maps"
            return sourceLink?.let { runCatching { URI(it).host }.getOrNull() }?.lowercase(Locale.US)?.removePrefix("www.")
        }

    val place: String?
        get() = listOf(city, location).firstOrNull { !it.isNullOrBlank() }?.trim()

    fun spokenLabel(today: LocalDate, isNew: Boolean): String = listOfNotNull(
        name, cuisine?.takeIf { it.isNotBlank() }, place, dateText(today), "new since you last looked".takeIf { isNew },
    ).joinToString(", ")

    /** The area rule the Dining filter uses. */
    fun isIn(areas: Set<RestaurantArea>): Boolean {
        if (areas.isEmpty()) return true
        val row = Restaurant(
            id = entryId, name = name, city = city, location = location, latitude = latitude, longitude = longitude,
        )
        return areas.any { it.matches(row) }
    }
}

/** The areas this phone follows and the entries already seen there. */
data class AreaFollows(
    val areas: Set<RestaurantArea> = emptySet(),
    val seen: Set<String> = emptySet(),
) {
    /** What is new in the followed areas. Nothing is new to someone who follows none. */
    fun unseen(entries: List<LedgerEntry>): Set<String> =
        if (areas.isEmpty()) {
            emptySet()
        } else {
            entries.filter { it.key !in seen && it.isIn(areas) }.mapTo(mutableSetOf()) { it.key }
        }

    val areaNames: String
        get() = if (areas.size > 2) "the ${areas.size} areas you follow" else areas.sorted().joinToString(" and ") { it.label }
}

/** The line under "Openings and closings" on the Dining list. */
fun ledgerSummary(entries: List<LedgerEntry>?, follows: AreaFollows, now: Instant): String {
    if (entries == null) return LEDGER_BLURB
    val unseen = follows.unseen(entries).size
    if (unseen > 0) return "$unseen new in ${follows.areaNames}"
    if (follows.areas.isNotEmpty()) return "Nothing new in ${follows.areaNames} since you last looked"

    val since = now.atZone(EventSlug.CENTRAL).toLocalDate().minusDays(30)
    fun recent(kind: LedgerKind) = entries.count { it.kind == kind && it.day?.isBefore(since) == false }
    fun counted(count: Int, one: String, many: String) = if (count == 0) null else "$count ${if (count == 1) one else many}"
    val parts = listOfNotNull(
        counted(recent(LedgerKind.OPENED), "opening", "openings"),
        counted(recent(LedgerKind.CLOSED), "closure", "closures"),
    )
    return if (parts.isEmpty()) LEDGER_BLURB else parts.joinToString(" and ") + " recorded in the last 30 days"
}

const val LEDGER_BLURB = "What opened, what closed and what's coming"

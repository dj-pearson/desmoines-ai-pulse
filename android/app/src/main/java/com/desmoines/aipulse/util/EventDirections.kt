package com.desmoines.aipulse.util

import com.desmoines.aipulse.data.model.Event

/** Where Directions sends someone when the row has no map pin. iOS Event.directionsURL. */
object EventDirections {

    /** Words in a venue or address that name no place to drive to. */
    private val NOT_A_PLACE = setOf(
        "", "des moines", "des moines ia", "des moines iowa", "des moines metro", "iowa", "downtown",
        "downtown des moines", "tba", "tbd", "various", "various locations", "multiple locations", "online", "virtual",
    )

    private val NOT_WORD = Regex("""[^\p{L}\p{N}]+""")

    private fun key(s: String): String = s.lowercase().split(NOT_WORD).filter { it.isNotEmpty() }.joinToString(" ")

    fun isOffered(event: Event): Boolean = event.coordinate != null || searchText(event) != null

    /** The venue with its address or city, or null when all the row says is "Des Moines". */
    fun searchText(event: Event): String? {
        val places = listOf(event.venue, event.location)
            .map { it.orEmpty().trim() }
            .filter { key(it) !in NOT_A_PLACE }
        val first = places.firstOrNull() ?: return null
        // An address that already names the venue says it once.
        val parts = if (places.size == 2 && key(first) in key(places[1])) mutableListOf(places[1]) else places.toMutableList()
        val town = event.city.orEmpty().trim()
        val said = parts.joinToString(" ") { key(it) }
        if (town.isNotEmpty()) {
            if (key(town) !in said) parts += town
        } else if ("des moines" !in said) {
            // Without a town the map may answer with the same name in another state.
            parts += "Iowa"
        }
        return parts.joinToString(", ")
    }
}

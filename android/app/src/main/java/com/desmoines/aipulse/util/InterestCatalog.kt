package com.desmoines.aipulse.util

/** One interest as stored in profiles.interests ([id]) and as shown ([label]). */
data class Interest(val id: String, val label: String)

/**
 * The interest ids every client stores, with their labels. Same list as
 * src/lib/interests.ts and ios InterestCatalog.swift.
 *
 * Android used to store its own display strings ("Food", "Business"), so an
 * interest picked on the web looked unselected here and tapping it added a
 * second copy. [normalize] maps those old values onto the shared ids.
 */
object InterestCatalog {

    val all: List<Interest> = listOf(
        Interest("food", "Food & Dining"),
        Interest("music", "Music & Concerts"),
        Interest("sports", "Sports & Recreation"),
        Interest("arts", "Arts & Culture"),
        Interest("nightlife", "Nightlife & Entertainment"),
        Interest("outdoor", "Outdoor Activities"),
        Interest("family", "Family Events"),
        Interest("networking", "Business & Networking"),
    )

    private val byId = all.associateBy { it.id }
    private val aliases = mapOf("business" to "networking")

    /**
     * Lowercased, trimmed ids in their original order with duplicates and
     * blanks removed. An id this build doesn't know is kept: it may come from a
     * newer client, and dropping it here would delete it on the next save.
     */
    fun normalize(raw: List<String>?): List<String> =
        raw.orEmpty()
            .map { it.trim().lowercase() }
            .filter { it.isNotEmpty() }
            .map { aliases[it] ?: it }
            .distinct()

    fun label(id: String): String = byId[id]?.label ?: id

    fun isKnown(id: String): Boolean = id in byId
}

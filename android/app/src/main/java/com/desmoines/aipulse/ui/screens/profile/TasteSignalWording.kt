package com.desmoines.aipulse.ui.screens.profile

import com.desmoines.aipulse.R
import com.desmoines.aipulse.data.model.TasteSignal

/**
 * A signal in words: "Music: 6 likes, 2 saves", or "Showing you less Sports: 4
 * skips". [plural] is Resources.getQuantityString, passed in so the sentence
 * can be tested without a device.
 */
internal object TasteSignalWording {

    fun categoryName(signal: TasteSignal): String = signal.category.trim().ifEmpty { "Other events" }

    fun describe(signal: TasteSignal, plural: (id: Int, count: Int) -> String): String {
        val name = categoryName(signal)
        val lead = if (signal.showsLess) "Showing you less $name" else name
        val counts = counts(signal).filter { it.second > 0 }.map { (id, count) -> plural(id, count) }
        return if (counts.isEmpty()) lead else "$lead: ${counts.joinToString(", ")}"
    }

    /** What decided the direction comes first. */
    private fun counts(signal: TasteSignal): List<Pair<Int, Int>> {
        val skips = R.plurals.taste_skips to signal.skips
        val positive = listOf(
            R.plurals.taste_likes to signal.likes,
            R.plurals.taste_boosts to signal.boosts,
            R.plurals.taste_saves to signal.saves,
            R.plurals.taste_opens to signal.opens,
            R.plurals.taste_views to signal.views,
        )
        return if (signal.showsLess) listOf(skips) + positive else positive + skips
    }
}

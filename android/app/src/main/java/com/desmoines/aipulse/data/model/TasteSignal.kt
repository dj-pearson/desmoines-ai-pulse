package com.desmoines.aipulse.data.model

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

/** One row of get_my_taste_signals(): what this account did with one category in the last 90 days. */
@Serializable
data class TasteSignal(
    @SerialName("category") private val storedCategory: String? = null,
    val likes: Int = 0,
    val boosts: Int = 0,
    val opens: Int = 0,
    val skips: Int = 0,
    val saves: Int = 0,
    val views: Int = 0,
    @SerialName("last_signal_at") val lastSignalAt: String? = null,
    val direction: String = MORE,
) {
    /**
     * Never null. Null means "every category" to forget_taste_signal, so a row
     * without a category has to be removed as "" or it would clear the lot.
     */
    val category: String get() = storedCategory.orEmpty()

    val showsLess: Boolean get() = direction == LESS

    companion object {
        const val MORE = "more"
        const val LESS = "less"
    }
}

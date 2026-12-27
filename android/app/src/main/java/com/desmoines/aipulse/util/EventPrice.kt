package com.desmoines.aipulse.util

/**
 * What an event's price text says. A port of src/lib/eventPrice.ts, held to it
 * by androidEventPriceParity.test.ts: no price is not free, it is unknown.
 */
object EventPrice {

    const val NOT_LISTED = "Price not listed"

    /**
     * The nonzero-amount pattern of the web's FREE_PRICE_FILTER, sent as is, so
     * the badge here and the filter on the server never disagree about a row.
     */
    const val NONZERO_AMOUNT = "[$] *[1-9]"

    private val NONZERO_AMOUNT_RE = Regex(NONZERO_AMOUNT)
    private val ZERO_RE = Regex("""^\$?0(\.0+)?$""")

    /**
     * True when the text says free, false when it names something else, null
     * when there is no price to read. "$25; kids under 5 free" is not free, and
     * neither is a range that starts at zero.
     */
    fun isFree(price: String?): Boolean? {
        val text = price?.trim()
        if (text.isNullOrEmpty()) return null
        if (text.contains("free", ignoreCase = true)) return !NONZERO_AMOUNT_RE.containsMatchIn(text)
        return ZERO_RE.matches(text)
    }

    /** "Free", the price as written, or [NOT_LISTED]. */
    fun label(price: String?): String = when (isFree(price)) {
        null -> NOT_LISTED
        true -> "Free"
        false -> price.orEmpty().trim()
    }
}

package com.desmoines.aipulse.data.model

import com.desmoines.aipulse.util.EventSlug
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import java.time.Instant
import java.time.format.DateTimeFormatter
import java.util.Locale

/** One restaurant with a dish on a menu we captured: a row of the `search_dishes` RPC. */
@Serializable
data class DishMatch(
    @SerialName("restaurant_id") val restaurantId: String,
    @SerialName("restaurant_data") val restaurant: Restaurant,
    @SerialName("item_name") val itemName: String,
    @SerialName("section_name") val sectionName: String? = null,
    /** Null when the menu is over 180 days old. A number or menu text such as "$12-15". */
    val price: JsonPrimitive? = null,
    @SerialName("captured_at") val capturedAt: String? = null,
    @SerialName("match_count") val matchCount: Int = 1,
) {
    val priceText: String?
        get() {
            val raw = price?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() } ?: return null
            val number = raw.toDoubleOrNull() ?: return raw
            return "$" + String.format(Locale.US, "%.2f", number)
        }

    /** "menu from Oct 11, 2026", or null when the date does not read. */
    val menuDateText: String?
        get() = capturedAt?.let(EventSlug::centralDate)
            ?.let { "menu from " + it.format(DateTimeFormatter.ofPattern("MMM d, yyyy", Locale.US)) }

    val moreText: String?
        get() = (matchCount - 1).takeIf { it > 0 }?.let { "and $it more" }

    fun spokenLabel(at: Instant): String = listOfNotNull(
        itemName, priceText, menuDateText, moreText, restaurant.name, RestaurantStatusText.card(restaurant, at)?.text,
    ).joinToString(", ")

    companion object {
        const val MAX_SHOWN = 5

        /** At most five matches in the chosen areas, places open now first, server order otherwise. */
        fun shown(matches: List<DishMatch>, areas: Set<RestaurantArea>, at: Instant): List<DishMatch> =
            matches
                .filter { match -> areas.isEmpty() || areas.any { it.matches(match.restaurant) } }
                .filter { it.restaurant.lifecycle != RestaurantLifecycle.CLOSED_PERMANENTLY }
                .distinctBy { it.restaurantId }
                .sortedByDescending { it.restaurant.openStatus(at).isOpen }
                .take(MAX_SHOWN)
    }
}

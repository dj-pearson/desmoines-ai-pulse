package com.desmoines.aipulse.data.model

import android.net.Uri
import androidx.compose.runtime.Immutable
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import java.time.Instant
import java.util.Locale

/**
 * Restaurant data model matching the Supabase `restaurants` table.
 * Mirrors iOS Restaurant.swift.
 */
@Immutable
@Serializable
data class Restaurant(
    val id: String,
    val name: String,
    val cuisine: String? = null,
    val location: String? = null,
    val city: String? = null,
    val rating: Double? = null,
    @SerialName("price_range") val priceRange: String? = null,
    val description: String? = null,
    val phone: String? = null,
    val website: String? = null,
    @SerialName("image_url") val imageUrl: String? = null,
    @SerialName("is_featured") val isFeatured: Boolean? = null,
    val latitude: Double? = null,
    val longitude: Double? = null,
    @SerialName("popularity_score") val popularityScore: Double? = null,
    val status: String? = null,
    val slug: String? = null,
    @SerialName("ai_writeup") val aiWriteup: String? = null,
    /** Structured Google hours (WEB-BE-045), kept as JSON and read leniently by [RestaurantHours]. */
    @SerialName("hours_json") val hoursJson: JsonElement? = null,
    /** Google's OPERATIONAL / CLOSED_TEMPORARILY / CLOSED_PERMANENTLY. */
    @SerialName("business_status") val businessStatus: String? = null,
    @SerialName("opening_date") val openingDate: String? = null,
    @SerialName("created_at") val createdAt: String? = null,
    @SerialName("updated_at") val updatedAt: String? = null,
) {

    // region Open/Closed Status

    companion object {
        val preview = Restaurant(
            id = "preview-1",
            name = "Zombie Burger + Drink Lab",
            cuisine = "American",
            location = "300 E Grand Ave",
            city = "Des Moines",
            rating = 4.5,
            priceRange = "$$",
            description = "Creative burgers with horror-themed names and craft cocktails in a fun, quirky atmosphere.",
            phone = "(515) 555-0123",
            website = "https://zombieburger.com",
            isFeatured = true,
            latitude = 41.5910,
            longitude = -93.6088,
        )
    }

    /**
     * Open status from `hours_json` on the Des Moines clock (AND-AUDIT-047), the
     * same rule as iOS Restaurant.openStatus(at:) and the web's restaurantHours.ts.
     * A Google CLOSED_* business_status or an unvisitable lifecycle `status` is
     * closed whatever the hours say.
     */
    fun openStatus(at: Instant = Instant.now()): OpenStatus =
        RestaurantHours.status(hoursJson, businessStatus, status, at)

    /**
     * True/false when the hours say, null when they don't. The list badge and both
     * Open now filters (Restaurants, Discover) call this; Central time per AND-AUDIT-036.
     */
    fun isOpenNow(): Boolean? = isOpenAt(Instant.now())

    /** [isOpenNow] for a given instant. */
    fun isOpenAt(instant: Instant): Boolean? {
        val s = openStatus(instant)
        return if (s == OpenStatus.Unknown) null else s.isOpen
    }

    val openStatusText: String
        get() = openStatus().line ?: "Hours unknown"

    // endregion

    // region Computed Properties

    val coordinate: LatLng?
        get() {
            val lat = latitude ?: return null
            val lng = longitude ?: return null
            if (lat == 0.0 && lng == 0.0) return null
            return LatLng(lat, lng)
        }

    val displayDescription: String
        get() = aiWriteup ?: description ?: ""

    val displayLocation: String
        get() = listOfNotNull(location, city).filter { it.isNotEmpty() }.joinToString(", ")

    val ratingText: String
        get() = rating?.let { String.format(Locale.US, "%.1f", it) } ?: "No rating"

    /** Count of '$' characters in priceRange. */
    val priceLevel: Int
        get() = priceRange?.count { it == '$' } ?: 0

    val callUri: Uri?
        get() {
            if (phone.isNullOrEmpty()) return null
            val cleaned = phone.replace(Regex("[^0-9+]"), "")
            return Uri.parse("tel:$cleaned")
        }

    val websiteUri: Uri?
        get() {
            if (website.isNullOrEmpty()) return null
            val url = if (website.startsWith("http")) website else "https://$website"
            return Uri.parse(url)
        }

    /** Full accessibility label for a compact card (name, cuisine, price range, rating). */
    val compactCardAccessibilityLabel: String
        get() {
            val parts = mutableListOf(name)
            cuisine?.let { parts.add(it) }
            if (!priceRange.isNullOrEmpty()) parts.add(priceRange)
            if (rating != null) parts.add("Rated $ratingText")
            return parts.joinToString(". ")
        }

    // endregion
}

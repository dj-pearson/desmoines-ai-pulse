package com.desmoines.aipulse.data.model

import android.net.Uri
import androidx.compose.runtime.Immutable
import com.desmoines.aipulse.util.EventSlug
import com.desmoines.aipulse.util.SafeLinkLauncher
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
    /** Who wrote [description]: google, restaurant, editor or ai. Null when it was never recorded. */
    @SerialName("description_source") val descriptionSource: String? = null,
    @SerialName("image_url") val imageUrl: String? = null,
    @SerialName("is_featured") val isFeatured: Boolean? = null,
    @SerialName("is_sponsored") val isSponsored: Boolean? = null,
    @SerialName("sponsored_until") val sponsoredUntil: String? = null,
    val latitude: Double? = null,
    val longitude: Double? = null,
    @SerialName("popularity_score") val popularityScore: Double? = null,
    val status: String? = null,
    val slug: String? = null,
    @SerialName("ai_writeup") val aiWriteup: String? = null,
    @SerialName("writeup_generated_at") val writeupGeneratedAt: String? = null,
    @SerialName("geo_summary") val geoSummary: String? = null,
    @SerialName("geo_key_facts") val geoKeyFacts: List<String?>? = null,
    @SerialName("geo_generated_at") val geoGeneratedAt: String? = null,
    /** Structured Google hours (WEB-BE-045), kept as JSON and read leniently by [RestaurantHours]. */
    @SerialName("hours_json") val hoursJson: JsonElement? = null,
    /** Google's OPERATIONAL / CLOSED_TEMPORARILY / CLOSED_PERMANENTLY. */
    @SerialName("business_status") val businessStatus: String? = null,
    /** When Google was last asked about this place's hours. */
    @SerialName("hours_checked_at") val hoursCheckedAt: String? = null,
    @SerialName("opening_date") val openingDate: String? = null,
    @SerialName("opening_timeframe") val openingTimeframe: String? = null,
    /** The row this one was merged into as a duplicate; the detail page follows it once. */
    @SerialName("merged_into") val mergedInto: String? = null,
    @SerialName("menu_url") val menuUrl: String? = null,
    val reservable: Boolean? = null,
    @SerialName("reservation_url") val reservationUrl: String? = null,
    @SerialName("reservation_provider") val reservationProvider: String? = null,
    @SerialName("google_maps_uri") val googleMapsUri: String? = null,
    @SerialName("google_review_count") val googleReviewCount: Int? = null,
    @SerialName("google_rating_checked_at") val googleRatingCheckedAt: String? = null,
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

    /** A paid placement that has not run out, the rule iOS and the web use. An unreadable end date counts as active. */
    fun isActivelySponsored(at: Instant): Boolean {
        if (isSponsored != true) return false
        val until = sponsoredUntil?.let(EventSlug::parseInstant) ?: return true
        return until.isAfter(at)
    }

    val coordinate: LatLng?
        get() {
            val lat = latitude ?: return null
            val lng = longitude ?: return null
            if (lat == 0.0 && lng == 0.0) return null
            return LatLng(lat, lng)
        }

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

    /** The restaurant's menu, http and https only. */
    val menuLink: String?
        get() = menuUrl?.trim()?.takeIf(SafeLinkLauncher::isSafeWebUrl)

    /**
     * Where Reserve goes: the booking page, or the Google listing when Google
     * says the place takes reservations and no booking page is stored.
     */
    val reserveLink: String?
        get() = reservationUrl?.trim()?.takeIf(SafeLinkLauncher::isSafeWebUrl)
            ?: googleMapsUri?.trim()?.takeIf { reservable == true && SafeLinkLauncher.isSafeWebUrl(it) }

    /**
     * "4.6 on Google, 312 reviews". Google is named only when the row records
     * a Google review count or rating check; otherwise the bare number.
     */
    val ratingLine: String?
        get() {
            val value = rating ?: return null
            val number = String.format(Locale.US, "%.1f", value)
            val count = googleReviewCount?.takeIf { it > 0 }
            return when {
                count != null -> "$number on Google, ${String.format(Locale.US, "%,d", count)} ${if (count == 1) "review" else "reviews"}"
                googleRatingCheckedAt != null -> "$number on Google"
                else -> number
            }
        }

    /** The price symbols in words, for a screen reader (iOS spokenPrice). */
    val spokenPrice: String?
        get() = when (priceRange?.trim()) {
            "$" -> "inexpensive"
            "$$" -> "moderate"
            "$$$" -> "expensive"
            "$$$$" -> "very expensive"
            else -> null
        }

    /** One spoken label for a list card: name, cuisine, price, rating, status, city. */
    fun cardSpokenLabel(at: Instant): String = listOfNotNull(
        "Sponsored".takeIf { isActivelySponsored(at) },
        name,
        cuisine?.takeIf { it.isNotBlank() },
        spokenPrice,
        rating?.let { "rated $ratingText out of 5" },
        RestaurantStatusText.card(this, at)?.text,
        city?.takeIf { it.isNotBlank() } ?: displayLocation.takeIf { it.isNotBlank() },
    ).joinToString(", ")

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

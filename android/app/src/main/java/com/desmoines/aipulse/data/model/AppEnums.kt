package com.desmoines.aipulse.data.model

import androidx.compose.ui.graphics.Color
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.LocalTime
import java.time.temporal.TemporalAdjusters
import java.util.Locale

// region Event Category

/**
 * The canonical event categories, in the order of
 * supabase/functions/_shared/eventCategories.json. [dbValue] is exactly the
 * string `events.category` holds and is what a query sends; [displayName] is
 * only for the screen. EventCategoryTest reads that file and fails when the two
 * lists differ. Names, order and hues are iOS's; the shades are darker so white
 * text on [color] keeps 4.5:1.
 */
enum class EventCategory(val dbValue: String, val displayName: String, val color: Color) {
    MUSIC("Music", "Music", Color(0xFF7B1FA2)),                         // purple
    SPORTS("Sports", "Sports", Color(0xFF047857)),                      // mint
    ARTS("Arts", "Arts & Culture", Color(0xFFC2185B)),                  // pink
    COMEDY("Comedy", "Comedy", Color(0xFF856404)),                      // yellow
    ENTERTAINMENT("Entertainment", "Entertainment", Color(0xFF3F51B5)), // indigo
    FAMILY("Family", "Family", Color(0xFF00728A)),                      // cyan
    FOOD("Food", "Food & Drink", Color(0xFFC2410C)),                    // orange
    MARKETS("Markets", "Markets", Color(0xFF795548)),                   // brown
    FESTIVAL("Festival", "Festival", Color(0xFFB45309)),                // orange
    OUTDOOR("Outdoor", "Outdoor", Color(0xFF2E7D32)),                   // green
    HEALTH("Health", "Health", Color(0xFFC62828)),                      // red
    COMMUNITY("Community", "Community", Color(0xFF1565C0)),             // blue
    BUSINESS("Business", "Business", Color(0xFF616161)),                // gray
    EDUCATION("Education", "Education", Color(0xFF00796B)),             // teal
    OTHER("Other", "Other", Color(0xFF5F6368));                         // gray

    companion object {
        /** The eight Home and Search lead with; the filter sheet has all fifteen. */
        val LEADING: List<EventCategory> =
            listOf(MUSIC, FOOD, FAMILY, ARTS, SPORTS, FESTIVAL, COMEDY, OUTDOOR)

        /**
         * Older and free-text spellings, checked in order after an exact match
         * fails; the first hit wins. iOS EventCategory.legacyAliases. This also
         * decodes a value an earlier build stored, such as "Art & Culture".
         */
        private val LEGACY_ALIASES: List<Pair<String, EventCategory>> = listOf(
            "food & drink" to FOOD, "food" to FOOD, "drink" to FOOD,
            "art & culture" to ARTS, "art" to ARTS, "culture" to ARTS, "theat" to ARTS,
            "nightlife" to ENTERTAINMENT,
            "charity" to COMMUNITY,
            "holiday" to FESTIVAL, "fair" to FESTIVAL, "parade" to FESTIVAL,
            "market" to MARKETS,
            "music" to MUSIC, "concert" to MUSIC,
            "sport" to SPORTS,
            "famil" to FAMILY, "kid" to FAMILY,
            "outdoor" to OUTDOOR,
            "comedy" to COMEDY,
            "general" to OTHER,
        )

        private val NOT_A_WORD = Regex("[^\\p{L}\\p{N}]+")

        /**
         * From a stored string: exact, then ignoring case, then a legacy alias
         * at the start of a word, so "Halloween Party" is not Arts for holding
         * "art". An alias with a space is matched as a phrase. Else [OTHER].
         */
        fun from(rawString: String?): EventCategory {
            val lowered = rawString?.trim()?.lowercase(Locale.ROOT)
            if (lowered.isNullOrEmpty()) return OTHER
            entries.firstOrNull { it.dbValue.lowercase(Locale.ROOT) == lowered }?.let { return it }
            val words = lowered.split(NOT_A_WORD)
            return LEGACY_ALIASES.firstOrNull { (needle, _) ->
                if (' ' in needle) needle in lowered else words.any { it.startsWith(needle) }
            }?.second ?: OTHER
        }
    }
}

// endregion

// region Price Range

enum class PriceRange(val symbol: String, val displayName: String) {
    BUDGET("$", "Budget ($)"),
    MODERATE("$$", "Moderate ($$)"),
    UPSCALE("$$$", "Upscale ($$$)"),
    FINE_DINING("$$$$", "Fine Dining ($$$$)");

    companion object {
        fun fromSymbol(symbol: String?): PriceRange? =
            entries.firstOrNull { it.symbol == symbol }
    }
}

// endregion

// region Location Area

enum class LocationArea(val displayName: String) {
    DOWNTOWN("Downtown Des Moines"),
    WEST_DES_MOINES("West Des Moines"),
    ANKENY("Ankeny"),
    URBANDALE("Urbandale"),
    CLIVE("Clive"),
    JOHNSTON("Johnston"),
    ALTOONA("Altoona"),
    WINDSOR_HEIGHTS("Windsor Heights"),
    WAUKEE("Waukee"),
    PLEASANT_HILL("Pleasant Hill");
}

// endregion

// region Attraction Type

enum class AttractionType(val displayName: String, val iconName: String) {
    MUSEUM("Museum", "museum"),
    PARK("Park", "park"),
    HISTORIC_SITE("Historic Site", "account_balance"),
    ENTERTAINMENT("Entertainment", "theater_comedy"),
    ZOO("Zoo", "pets"),
    GARDEN("Garden", "eco"),
    SPORTS("Sports Venue", "sports_tennis"),
    SHOPPING("Shopping", "shopping_bag"),
    OTHER("Other", "place");

    companion object {
        fun from(rawString: String?): AttractionType =
            entries.firstOrNull { it.displayName == rawString } ?: OTHER
    }
}

// endregion

// region Content Type

enum class ContentType(val value: String) {
    EVENT("event"),
    RESTAURANT("restaurant"),
    ATTRACTION("attraction"),
    PLAYGROUND("playground");
}

// endregion

// region User Role

enum class UserRole(val value: String) {
    USER("user"),
    MODERATOR("moderator"),
    ADMIN("admin"),
    ROOT_ADMIN("root_admin");

    companion object {
        fun from(rawString: String?): UserRole =
            entries.firstOrNull { it.value == rawString } ?: USER
    }
}

// endregion

// region Sort Options

enum class EventSortOption(val displayName: String) {
    DATE("Date"),
    DISTANCE("Distance"),
    POPULARITY("Popularity");
}

enum class RestaurantSortOption(val displayName: String) {
    POPULARITY("Popular"),
    RATING("Rating"),
    NEWEST("Newest"),
    ALPHABETICAL("A-Z"),
    PRICE_LOW("Price: Low"),
    PRICE_HIGH("Price: High"),

    /** Needs the user's location; the Dining screen asks for it only when this is chosen. */
    NEAREST("Nearest");
}

// endregion

// region Date Filter Preset

enum class DateFilterPreset(val displayName: String) {
    TODAY("Today"),
    TOMORROW("Tomorrow"),
    THIS_WEEKEND("This Weekend"),
    THIS_WEEK("This Week"),
    NEXT_WEEK("Next Week"),
    THIS_MONTH("This Month");

    /**
     * The Des Moines days this preset covers: the first day, and the day after
     * the last (exclusive). Mirrors iOS DateFilterPreset.dateRange.
     *
     * [today] is the Des Moines day, not the device's. Turn the result into
     * PostgREST bounds with EventTimeText.presetBounds, which pins each day to
     * Central midnight with its offset (AND-AUDIT-031). The old version sent
     * bare local midnights that PostgREST read as UTC, so Today ran from 7pm
     * yesterday to 7pm today Central.
     */
    fun dayRange(today: LocalDate): Pair<LocalDate, LocalDate> = when (this) {
        TODAY -> today to today.plusDays(1)
        TOMORROW -> today.plusDays(1) to today.plusDays(2)
        THIS_WEEKEND -> {
            val saturday = when (today.dayOfWeek) {
                DayOfWeek.SATURDAY -> today
                // On Sunday "this weekend" is still Saturday..Monday.
                DayOfWeek.SUNDAY -> today.minusDays(1)
                else -> today.with(TemporalAdjusters.next(DayOfWeek.SATURDAY))
            }
            saturday to saturday.plusDays(2)
        }
        THIS_WEEK -> today to today.plusDays(7)
        NEXT_WEEK -> today.plusDays(7) to today.plusDays(14)
        THIS_MONTH -> today to today.plusMonths(1)
    }
}

// endregion

// region Subscription Tier

enum class SubscriptionTier(val displayName: String) {
    FREE("Free"),
    INSIDER("Insider"),
    VIP("VIP");

    val maxFavorites: Int
        get() = when (this) {
            FREE -> 3
            INSIDER, VIP -> Int.MAX_VALUE
        }

    /** Insider+ unlocks premium features (write reviews, the distance filter, etc.). */
    val isPremium: Boolean get() = this == INSIDER || this == VIP

    val features: List<String>
        get() = when (this) {
            FREE -> listOf(
                "Browse events & restaurants",
                "Save up to 3 favorites",
                "Basic text search",
                "View ratings & reviews",
                "Weekly email digest",
            )
            INSIDER -> listOf(
                "Everything in Free, plus:",
                "AI Trip Planner (5 trips/month)",
                "Unlimited favorites",
                "Distance filter for events",
                "Write reviews & ratings",
                "Saved searches & event alerts",
                "Ad-free experience",
            )
            // Only VIP features Android implements (AND-OVH-008). Unlimited
            // trips is TripPlannerViewModel's VIP branch. The web's other VIP
            // perks and the XP multiplier have no Android code behind them,
            // so they are not sold here until they ship.
            VIP -> listOf(
                "Everything in Insider, plus:",
                "Unlimited AI Trip Planner",
            )
        }

    /**
     * [features] without the Trip Planner rows, for while it is paused
     * (AND-OVH-011). The paywall must not sell a feature that can't run.
     */
    fun features(showTripPlanner: Boolean): List<String> =
        if (showTripPlanner) features else features.filterNot { it.contains("Trip Planner") }

    companion object {
        fun from(rawString: String?): SubscriptionTier =
            entries.firstOrNull { it.name.lowercase() == rawString?.lowercase() } ?: FREE
    }
}

// endregion

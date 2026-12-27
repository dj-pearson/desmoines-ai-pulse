package com.desmoines.aipulse.data.model

import java.util.Locale

/**
 * Where a restaurant is, as a filter: the web's thirteen areas, with the labels
 * and boxes of src/lib/eventAreas.ts. Change the two together.
 *
 * A town matches on `city`, or on an address ending in the town when `city` is
 * null, so "4000 Urbandale Ave, Des Moines" is not Urbandale and West Des
 * Moines is not Des Moines. A district matches on coordinates.
 */
enum class RestaurantArea(
    val slug: String,
    val label: String,
    val city: String? = null,
    val box: Box? = null,
) {
    DES_MOINES("des-moines", "Des Moines", city = "Des Moines"),
    WEST_DES_MOINES("west-des-moines", "West Des Moines", city = "West Des Moines"),
    ANKENY("ankeny", "Ankeny", city = "Ankeny"),
    URBANDALE("urbandale", "Urbandale", city = "Urbandale"),
    CLIVE("clive", "Clive", city = "Clive"),
    JOHNSTON("johnston", "Johnston", city = "Johnston"),
    ALTOONA("altoona", "Altoona", city = "Altoona"),
    WINDSOR_HEIGHTS("windsor-heights", "Windsor Heights", city = "Windsor Heights"),
    WAUKEE("waukee", "Waukee", city = "Waukee"),
    DOWNTOWN("downtown", "Downtown / Court Ave", box = Box(41.579, -93.6425, 41.596, -93.6165)),
    EAST_VILLAGE("east-village", "East Village", box = Box(41.583, -93.6165, 41.598, -93.6)),
    VALLEY_JUNCTION("valley-junction", "Valley Junction", box = Box(41.568, -93.718, 41.576, -93.704)),
    INGERSOLL("ingersoll", "Ingersoll", box = Box(41.579, -93.682, 41.5875, -93.645));

    data class Box(val south: Double, val west: Double, val north: Double, val east: Double)

    /** This area as one member of a PostgREST `or` group. Fixed strings only, nothing typed by a user. */
    val clause: String
        get() {
            box?.let {
                return "and(latitude.gte.${it.south},latitude.lte.${it.north}," +
                    "longitude.gte.${it.west},longitude.lte.${it.east})"
            }
            val town = requireNotNull(city)
            val endings = listOf("%, $town", "%, $town, IA%", "%, $town, Iowa%")
                .joinToString(",") { "location.ilike.\"$it\"" }
            return "city.ilike.\"$town\",and(city.is.null,or($endings))"
        }

    /** [clause] for a row already in hand. */
    fun matches(restaurant: Restaurant): Boolean {
        box?.let {
            val lat = restaurant.latitude ?: return false
            val lng = restaurant.longitude ?: return false
            return lat in it.south..it.north && lng in it.west..it.east
        }
        val town = requireNotNull(city).lowercase(Locale.US)
        restaurant.city?.let { return it.trim().lowercase(Locale.US) == town }
        val address = restaurant.location?.lowercase(Locale.US) ?: return false
        return address.endsWith(", $town") || ", $town, ia" in address || ", $town, iowa" in address
    }
}

package com.desmoines.aipulse.data.model

/**
 * The web's six diets (src/lib/restaurantDiets.ts), kept in step by
 * src/hooks/__tests__/androidDietaryParity.test.ts, which reads this file.
 *
 * A KEYWORD MATCH, NOT A VERIFICATION. A row matches when its name, description
 * or cuisine contains one of the words, and "no vegan options" contains
 * "vegan". The label is "Mentions vegan" for that reason.
 */
enum class RestaurantDiet(val key: String, val label: String, val keywords: List<String>) {
    VEGAN("vegan", "Mentions vegan", listOf("vegan")),
    VEGETARIAN("vegetarian", "Mentions vegetarian", listOf("vegetarian", "veggie")),
    GLUTEN_FREE("gluten-free", "Mentions gluten-free", listOf("gluten free", "gluten-free", "celiac")),
    KETO("keto", "Mentions keto", listOf("keto", "low carb", "ketogenic")),
    HALAL("halal", "Mentions halal", listOf("halal")),
    KOSHER("kosher", "Mentions kosher", listOf("kosher"));

    /** This diet as members of a PostgREST `or` group. */
    val clause: String
        get() = keywords.joinToString(",") { word ->
            listOf("name", "description", "cuisine").joinToString(",") { "$it.ilike.\"%$word%\"" }
        }

    companion object {
        fun fromKey(key: String?): RestaurantDiet? = entries.firstOrNull { it.key == key?.trim()?.lowercase() }
    }
}

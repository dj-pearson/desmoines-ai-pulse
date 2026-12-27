package com.desmoines.aipulse.data.remote

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.lang.reflect.Modifier

/** Every field of the query is in its cache key, including ones added after this was written. */
class EventsQueryCacheKeyTest {

    private val fields = EventsQuery::class.java.declaredFields
        .filterNot { Modifier.isStatic(it.modifiers) || it.isSynthetic }

    /** A copy of [query] with one field changed, through the backing field so no name is listed here. */
    private fun changed(query: EventsQuery, index: Int): EventsQuery {
        val copy = query.copy()
        val field = fields[index].apply { isAccessible = true }
        val value: Any = when (val now = field.get(copy)) {
            is Boolean -> !now
            is Int -> now + 1
            else -> when (field.type) {
                String::class.java -> "changed"
                java.lang.Boolean::class.java -> true
                java.lang.Double::class.java -> 1.5
                java.lang.Integer::class.java -> 7
                else -> error("Teach this test a value for ${field.name}: ${field.type}")
            }
        }
        field.set(copy, value)
        return copy
    }

    @Test
    fun `changing any one field changes the key`() {
        val base = EventsQuery()
        assertTrue(fields.size >= 9, "reflection found only ${fields.map { it.name }}")
        for (i in fields.indices) {
            assertNotEquals(base.cacheKey(), changed(base, i).cacheKey(), "${fields[i].name} is not in cacheKey()")
        }
    }

    @Test
    fun `equal queries share a key`() {
        assertEquals(EventsQuery(category = "Music").cacheKey(), EventsQuery(category = "Music").cacheKey())
    }

    @Test
    fun `a value in one field is not the same value in another`() {
        assertNotEquals(EventsQuery(dateStart = "2026-07-01").cacheKey(), EventsQuery(dateEnd = "2026-07-01").cacheKey())
        assertTrue(EventsQuery().cacheKey().startsWith("events2:"))
    }
}

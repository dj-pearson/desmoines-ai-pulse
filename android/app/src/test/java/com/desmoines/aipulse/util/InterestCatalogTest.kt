package com.desmoines.aipulse.util

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Test

/** The cases of ios InterestCatalogTests.swift, so both apps store the same ids. */
class InterestCatalogTest {

    @Test
    fun `old labels become ids, business becomes networking, repeats go`() {
        assertEquals(
            listOf("food", "networking", "kayaking"),
            InterestCatalog.normalize(listOf("Food", "Business", "food", "kayaking")),
        )
    }

    @Test
    fun `blanks are dropped and spaces trimmed`() {
        assertEquals(listOf("music"), InterestCatalog.normalize(listOf("  Music ", "", "   ")))
        assertEquals(emptyList<String>(), InterestCatalog.normalize(null))
    }

    @Test
    fun `an unknown id keeps its own name`() {
        assertEquals("kayaking", InterestCatalog.label("kayaking"))
        assertFalse(InterestCatalog.isKnown("kayaking"))
        assertEquals("Music & Concerts", InterestCatalog.label("music"))
    }

    @Test
    fun `ids and labels match the web's list`() {
        val source = RepoFiles.read("src/lib/interests.ts")
        val web = Regex("""id:\s*"([^"]+)"[^}]*?label:\s*"([^"]+)"""").findAll(source)
            .map { it.groupValues[1] to it.groupValues[2] }.toList()

        assertEquals(8, web.size, "src/lib/interests.ts no longer parses here")
        assertEquals(web, InterestCatalog.all.map { it.id to it.label })
    }
}

package com.desmoines.aipulse.util

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

/** A consent row naming the wrong version records agreement to a document nobody was shown. */
class PolicyVersionsTest {

    @Test
    fun `versions equal src-lib-policyVersions`() {
        val source = RepoFiles.read("src/lib/policyVersions.ts")
        val dates = Regex("""const (\w+) = "(\d{4}-\d{2}-\d{2})"""").findAll(source)
            .associate { it.groupValues[1].uppercase() to it.groupValues[2] }

        assertEquals(PolicyVersions.TERMS, dates.entries.single { "TERMS" in it.key }.value)
        assertEquals(PolicyVersions.PRIVACY, dates.entries.single { "PRIVACY" in it.key }.value)
    }
}

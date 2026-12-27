package com.desmoines.aipulse.util

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test
import org.junit.jupiter.params.ParameterizedTest
import org.junit.jupiter.params.provider.ValueSource

/** The list src/lib/__tests__/securityUtils.email.test.ts runs against the web's rules. */
class PasswordRulesTest {

    @ParameterizedTest
    @ValueSource(strings = ["abc-DEF-123", "abcDEF123~", "Abcdefg1!"])
    fun `accepts what the web accepts`(password: String) = assertNull(PasswordRules.problem(password))

    // "NoSymbol123" and "Password1" used to pass here and be refused by the server.
    @ParameterizedTest
    @ValueSource(strings = ["", "abcdefgh", "Short1!", "NoSymbol123", "Password1", "ABCDEFG1!", "Abcdefgh!"])
    fun `refuses what the web refuses`(password: String) {
        assertNotNull(PasswordRules.problem(password))
    }

    @Test
    fun `128 characters is the most`() {
        val base = "Abcdefg1!"
        assertNull(PasswordRules.problem(base.padEnd(128, 'a')))
        assertEquals(PasswordRules.TOO_LONG_MESSAGE, PasswordRules.problem(base.padEnd(129, 'a')))
    }

    @Test
    fun `the confirmation has to match`() {
        assertEquals(PasswordRules.MISMATCH_MESSAGE, PasswordRules.problem("Abcdefg1!", "Abcdefg1"))
        assertNull(PasswordRules.problem("Abcdefg1!", "Abcdefg1!"))
    }
}

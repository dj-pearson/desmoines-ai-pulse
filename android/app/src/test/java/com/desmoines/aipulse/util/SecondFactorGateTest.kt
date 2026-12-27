package com.desmoines.aipulse.util

import com.desmoines.aipulse.testing.TestSessions
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class SecondFactorGateTest {

    private val gate = SecondFactorGate()

    @Test
    fun `no factor owes nothing`() = assertFalse(gate.isOwed(TestSessions.session(aal = "aal1")))

    @Test
    fun `a verified factor at aal1 owes the code`() =
        assertTrue(gate.isOwed(TestSessions.session(aal = "aal1", factors = listOf(TestSessions.factor()))))

    @Test
    fun `aal2 has already given it`() =
        assertFalse(gate.isOwed(TestSessions.session(aal = "aal2", factors = listOf(TestSessions.factor()))))

    @Test
    fun `a factor that was never finished being set up doesn't count`() =
        assertFalse(gate.isOwed(TestSessions.session(factors = listOf(TestSessions.factor(status = "unverified")))))

    @Test
    fun `an unreadable token lets the person in`() {
        val factors = listOf(TestSessions.factor())
        assertFalse(gate.isOwed(TestSessions.session(accessToken = "not-a-jwt", factors = factors)))
        assertFalse(gate.isOwed(TestSessions.session(aal = null, factors = factors)))
    }
}

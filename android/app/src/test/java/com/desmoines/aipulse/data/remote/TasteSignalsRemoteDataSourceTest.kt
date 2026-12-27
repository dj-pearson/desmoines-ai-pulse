package com.desmoines.aipulse.data.remote

import com.desmoines.aipulse.data.repository.ForYouRepository
import com.desmoines.aipulse.data.repository.TasteSignalsRepositoryImpl
import com.desmoines.aipulse.testing.FakeSupabase
import com.desmoines.aipulse.testing.FakeSupabase.Response
import io.mockk.mockk
import io.mockk.verify
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class TasteSignalsRemoteDataSourceTest {

    private val forYou = mockk<ForYouRepository>(relaxed = true)

    private fun repository(fake: FakeSupabase) =
        TasteSignalsRepositoryImpl(TasteSignalsRemoteDataSource(fake.client), forYou)

    @Test
    fun `rows decode, and a column this build doesn't know is ignored`() = runTest {
        val rows = """[
            {"category":"Music","likes":6,"boosts":0,"opens":0,"skips":0,"saves":2,"views":0,
             "last_signal_at":"2026-03-01T00:00:00Z","direction":"more","weight":0.7},
            {"category":null,"likes":0,"boosts":0,"opens":1,"skips":4,"saves":0,"views":0,"last_signal_at":null,"direction":"less"}
        ]"""
        val signals = repository(FakeSupabase { Response(body = rows) }).fetch().getOrThrow()!!

        assertEquals(6, signals[0].likes)
        assertEquals("", signals[1].category)
        assertTrue(signals[1].showsLess)
    }

    @Test
    fun `a backend without the function answers null, any other failure is one`() = runTest {
        listOf("PGRST202" to 404, "42883" to 404).forEach { (code, status) ->
            val missing = FakeSupabase { Response(status, """{"code":"$code","message":"no function"}""") }
            assertNull(repository(missing).fetch().getOrThrow())
        }
        val broken = FakeSupabase { Response(500, """{"code":"XX000","message":"down"}""") }
        assertTrue(repository(broken).fetch().isFailure)
    }

    @Test
    fun `clear all sends an explicit null, one category sends its name`() = runTest {
        val fake = FakeSupabase { Response(body = "3") }
        val repository = repository(fake)

        repository.forget(null)
        repository.forget("")
        repository.forget("Music")

        assertEquals(
            listOf("""{"p_category":null}""", """{"p_category":""}""", """{"p_category":"Music"}"""),
            fake.sent("POST", "/rpc/forget_taste_signal").map { it.body },
        )
        verify(exactly = 3) { forYou.requestRefresh() }
    }

    @Test
    fun `a failed removal doesn't reload the rail`() = runTest {
        assertTrue(repository(FakeSupabase { Response(500, "{}") }).forget("Music").isFailure)
        verify(exactly = 0) { forYou.requestRefresh() }
    }
}

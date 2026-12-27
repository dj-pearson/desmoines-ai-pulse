package com.desmoines.aipulse.data.remote

import io.github.jan.supabase.createSupabaseClient
import io.github.jan.supabase.postgrest.Postgrest
import io.ktor.client.engine.okhttp.OkHttp
import kotlinx.coroutines.runBlocking
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** Where restaurant saves are kept: the table web and iOS use, plus the one older Android builds wrote. */
class RestaurantFavoritesRemoteTest {

    private class Sent(val method: String, val table: String, val query: String, val body: String)

    private val sent = mutableListOf<Sent>()
    private var reply: (Sent) -> Pair<Int, String> = { 200 to "[]" }

    private val source = FavoritesRemoteDataSource(
        createSupabaseClient("https://example.supabase.co", "anon") {
            httpEngine = OkHttp.create {
                addInterceptor(
                    Interceptor { chain ->
                        val request = chain.request()
                        val call = Sent(
                            request.method,
                            request.url.encodedPath.substringAfter("/rest/v1/"),
                            request.url.query.orEmpty(),
                            Buffer().also { request.body?.writeTo(it) }.readUtf8(),
                        )
                        sent += call
                        val (code, body) = reply(call)
                        Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(code).message("reply")
                            .body(body.toResponseBody("application/json".toMediaType())).build()
                    },
                )
            }
            install(Postgrest)
        },
    )

    private fun error(code: String) = """{"code":"$code","message":"refused"}"""

    @Test
    fun `a save goes to content_favorites, where the website reads it`() = runBlocking {
        reply = { 201 to "" }
        source.addRestaurantFavorite("me", "r1")
        val call = sent.single()
        assertEquals("POST content_favorites", "${call.method} ${call.table}")
        listOf(""""user_id":"me"""", """"content_type":"restaurant"""", """"content_id":"r1"""").forEach {
            assertTrue(it in call.body, call.body)
        }
    }

    @Test
    fun `saved elsewhere already is saved, over the plan is the limit, anything else is an error`() {
        reply = { 409 to error("23505") }
        runBlocking { source.addRestaurantFavorite("me", "r1") }
        reply = { 402 to error("PT402") }
        assertThrows(FavoritesException.ServerLimitReached::class.java) {
            runBlocking { source.addRestaurantFavorite("me", "r1") }
        }
        reply = { 500 to error("57014") }
        assertThrows(Exception::class.java) { runBlocking { source.addRestaurantFavorite("me", "r1") } }
    }

    @Test
    fun `a load reads both tables, for this user's restaurants only`() = runBlocking {
        reply = {
            200 to if (it.table == "content_favorites") """[{"content_id":"web"}]""" else """[{"restaurant_id":"old"}]"""
        }
        assertEquals(setOf("web", "old"), source.loadRestaurantFavoriteIds("me"))
        val current = sent.first { it.table == "content_favorites" }.query
        assertTrue("user_id=eq.me" in current && "content_type=eq.restaurant" in current, current)
    }

    @Test
    fun `the older table being gone does not lose the saved list`() = runBlocking {
        reply = {
            if (it.table == "content_favorites") 200 to """[{"content_id":"web"}]""" else 404 to error("PGRST205")
        }
        assertEquals(setOf("web"), source.loadRestaurantFavoriteIds("me"))
        source.removeRestaurantFavorite("me", "web")
    }

    @Test
    fun `a remove clears both tables, one restaurant only`() = runBlocking {
        source.removeRestaurantFavorite("me", "r1")
        assertEquals(
            listOf("DELETE content_favorites", "DELETE user_restaurant_interactions"),
            sent.map { "${it.method} ${it.table}" },
        )
        assertTrue("content_id=eq.r1" in sent[0].query && "user_id=eq.me" in sent[0].query, sent[0].query)
        assertTrue("restaurant_id=eq.r1" in sent[1].query && "user_id=eq.me" in sent[1].query, sent[1].query)
    }
}

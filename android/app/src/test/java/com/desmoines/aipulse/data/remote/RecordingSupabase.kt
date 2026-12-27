package com.desmoines.aipulse.data.remote

import io.github.jan.supabase.SupabaseClient
import io.github.jan.supabase.createSupabaseClient
import io.github.jan.supabase.postgrest.Postgrest
import io.github.jan.supabase.serializer.KotlinXSerializer
import io.ktor.client.engine.okhttp.OkHttp
import kotlinx.serialization.json.Json
import okhttp3.HttpUrl
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody

/** A canned PostgREST answer. */
data class Reply(val body: String = "[]", val code: Int = 200)

/**
 * A real supabase-kt client whose requests stop at an interceptor, so a test
 * reads the URL PostgREST would have been sent and nothing leaves the machine.
 */
class RecordingSupabase(private val answer: (HttpUrl) -> Reply = { Reply() }) {
    val urls = mutableListOf<HttpUrl>()

    val client: SupabaseClient = createSupabaseClient("https://test.supabase.co", "anon") {
        defaultSerializer = KotlinXSerializer(Json { ignoreUnknownKeys = true })
        httpEngine = OkHttp.create { addInterceptor(Interceptor { chain -> reply(chain) }) }
        install(Postgrest)
    }

    private fun reply(chain: Interceptor.Chain): Response {
        val url = chain.request().url
        synchronized(urls) { urls += url }
        val reply = answer(url)
        return Response.Builder()
            .request(chain.request())
            .protocol(Protocol.HTTP_1_1)
            .code(reply.code)
            .message("canned")
            .header("Content-Range", "0-0/0")
            .body(reply.body.toResponseBody("application/json".toMediaType()))
            .build()
    }

    /** The decoded query of the only request. */
    fun params(): Map<String, List<String?>> =
        urls.single().let { url -> url.queryParameterNames.associateWith { url.queryParameterValues(it) } }
}

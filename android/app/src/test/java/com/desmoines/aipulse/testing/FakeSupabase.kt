package com.desmoines.aipulse.testing

import io.github.jan.supabase.SupabaseClient
import io.github.jan.supabase.auth.Auth
import io.github.jan.supabase.auth.MemoryCodeVerifierCache
import io.github.jan.supabase.auth.MemorySessionManager
import io.github.jan.supabase.auth.auth
import io.github.jan.supabase.auth.exception.AuthRestException
import io.github.jan.supabase.auth.user.Identity
import io.github.jan.supabase.auth.user.UserInfo
import io.github.jan.supabase.auth.user.UserMfaFactor
import io.github.jan.supabase.auth.user.UserSession
import io.github.jan.supabase.createSupabaseClient
import io.github.jan.supabase.functions.Functions
import io.github.jan.supabase.postgrest.Postgrest
import io.ktor.client.engine.HttpClientEngineBase
import io.ktor.client.engine.HttpClientEngineConfig
import io.ktor.client.engine.callContext
import io.ktor.client.plugins.HttpTimeoutCapability
import io.ktor.client.request.HttpRequestData
import io.ktor.client.request.HttpResponseData
import io.ktor.client.statement.HttpResponse
import io.ktor.client.statement.request
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpProtocolVersion
import io.ktor.http.HttpStatusCode
import io.ktor.http.Url
import io.ktor.http.content.OutgoingContent
import io.ktor.http.headersOf
import io.ktor.util.date.GMTDate
import io.ktor.utils.io.ByteReadChannel
import io.ktor.utils.io.InternalAPI
import io.mockk.every
import io.mockk.mockk
import java.util.Base64
import kotlinx.datetime.Instant
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * A real supabase-kt client whose HTTP goes to [respond]. The requests
 * themselves are the contract with the server (which columns a PATCH holds,
 * whether a null is sent, what happens when the socket dies), and a mocked
 * client can't show any of that.
 */
class FakeSupabase(private val respond: (Request) -> Response) {

    data class Request(val method: String, val url: Url, val body: String) {
        val path: String get() = url.encodedPath
    }

    data class Response(val status: Int = 200, val body: String = "[]")

    val requests = mutableListOf<Request>()

    val client: SupabaseClient = createSupabaseClient("https://project.example.com", "test-anon-key") {
        httpEngine = Engine()
        install(Auth) {
            enableLifecycleCallbacks = false
            autoLoadFromStorage = false
            alwaysAutoRefresh = false
            sessionManager = MemorySessionManager()
            codeVerifierCache = MemoryCodeVerifierCache()
        }
        install(Postgrest)
        install(Functions)
    }

    suspend fun signIn(session: UserSession = TestSessions.session()) {
        client.auth.importSession(session, autoRefresh = false)
    }

    fun sent(method: String, pathEnd: String): List<Request> =
        requests.filter { it.method == method && it.path.endsWith(pathEnd) }

    @OptIn(InternalAPI::class)
    private inner class Engine : HttpClientEngineBase("fake") {
        override val config = HttpClientEngineConfig()
        override val supportedCapabilities = setOf(HttpTimeoutCapability)

        override suspend fun execute(data: HttpRequestData): HttpResponseData {
            val body = when (val content = data.body) {
                is OutgoingContent.ByteArrayContent -> content.bytes().decodeToString()
                else -> ""
            }
            val request = Request(data.method.value, data.url, body)
            requests += request
            val response = respond(request)
            return HttpResponseData(
                statusCode = HttpStatusCode.fromValue(response.status),
                requestTime = GMTDate(),
                headers = headersOf(HttpHeaders.ContentType, "application/json"),
                version = HttpProtocolVersion.HTTP_1_1,
                body = ByteReadChannel(response.body),
                callContext = callContext(),
            )
        }
    }
}

object TestSessions {

    const val USER_ID = "user-1"

    fun token(aal: String?): String {
        val encode = { json: String -> Base64.getUrlEncoder().withoutPadding().encodeToString(json.toByteArray()) }
        val claims = if (aal == null) """{"sub":"$USER_ID"}""" else """{"sub":"$USER_ID","aal":"$aal"}"""
        return "${encode("""{"alg":"none"}""")}.${encode(claims)}.sig"
    }

    fun factor(status: String = "verified", type: String = "totp") = UserMfaFactor(
        id = "factor-1",
        createdAt = Instant.fromEpochSeconds(0),
        updatedAt = Instant.fromEpochSeconds(0),
        status = status,
        friendlyName = null,
        factorType = type,
    )

    fun session(
        userId: String = USER_ID,
        email: String = "ada@example.com",
        aal: String? = "aal1",
        accessToken: String = token(aal),
        factors: List<UserMfaFactor> = emptyList(),
        providers: List<String> = listOf("email"),
        userMetadata: JsonObject? = null,
    ) = UserSession(
        accessToken = accessToken,
        refreshToken = "refresh",
        expiresIn = 3600,
        tokenType = "bearer",
        user = UserInfo(
            aud = "authenticated",
            id = userId,
            email = email,
            factors = factors,
            appMetadata = JsonObject(mapOf("providers" to JsonArray(providers.map(::JsonPrimitive)))),
            userMetadata = userMetadata,
            identities = emptyList<Identity>(),
        ),
    )

    /** What GoTrue's error looks like once supabase-kt has thrown it. */
    fun authError(code: String, description: String = code, status: Int = 400): AuthRestException =
        AuthRestException(code, description, response(status))

    /** A response whose request carries a bearer token, as every real one does. */
    fun response(status: Int): HttpResponse {
        val response = mockk<HttpResponse>(relaxed = true)
        every { response.status } returns HttpStatusCode.fromValue(status)
        every { response.request.url } returns Url("https://project.example.com/auth/v1/user?apikey=SECRET")
        every { response.request.headers } returns headersOf(HttpHeaders.Authorization to listOf("Bearer SECRET"), "apikey" to listOf("SECRET"))
        return response
    }
}

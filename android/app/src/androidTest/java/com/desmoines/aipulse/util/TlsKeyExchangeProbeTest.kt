package com.desmoines.aipulse.util

import android.os.Build
import android.util.Log
import androidx.test.ext.junit.runners.AndroidJUnit4
import okhttp3.Request
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.IOException

/**
 * Which TLS key-exchange group Android's TLS stack negotiates with the Supabase
 * host (WEB-SEC-092).
 *
 * Harvest-now-decrypt-later: app traffic recorded under a classical-only key
 * exchange (X25519) can be decrypted once a large quantum computer exists;
 * under the hybrid X25519MLKEM768 it cannot. scripts/check-pq-tls.mjs measures
 * the server side weekly. The client side depends on the platform's TLS
 * provider (Conscrypt/BoringSSL) and the OkHttp version, so it is measured
 * here, on a real Android runtime, through the app's own pinned client.
 * A JVM unit test would measure the JDK's TLS instead, which the app never uses.
 *
 * Supabase is behind Cloudflare, whose /cdn-cgi/trace page reports the
 * negotiated group as a `kex=` line. The measurement test prints it with tag
 * PQ-TLS-PROBE and is skipped (never failed) without network:
 * it measures, it does not guard. Lives in androidTest so nothing ships.
 */
@RunWith(AndroidJUnit4::class)
class TlsKeyExchangeProbeTest {

    private fun keyExchange(trace: String): String? =
        trace.lineSequence().firstOrNull { it.startsWith("kex=") }?.removePrefix("kex=")?.trim()?.ifEmpty { null }

    private fun isPostQuantum(kex: String) = kex.uppercase().contains("MLKEM")

    @Test
    fun parsesTheKexLine() {
        assertEquals("X25519MLKEM768", keyExchange("fl=1\ntls=TLSv1.3\nkex=X25519MLKEM768\nsni=plaintext\n"))
        assertNull(keyExchange("tls=TLSv1.3\n"))
        assertNull(keyExchange("kex=\n"))
        assertTrue(isPostQuantum("X25519MLKEM768"))
        assertFalse(isPostQuantum("X25519"))
    }

    @Test
    fun measureOnThisRuntime() {
        // The production project host, not BuildConfig.SUPABASE_URL: CI builds
        // carry placeholder values, and what is measured here is the client's
        // offer, which needs a server known to accept the hybrid group. This
        // host did on 2026-12-03 (pq-tls-baseline.json).
        val base = "https://wtkhfqpmcegzcbngroui.supabase.co"
        val client = CertificatePinningService.createPinnedClient()
        val body = try {
            client.newCall(Request.Builder().url("$base/cdn-cgi/trace").build()).execute().use { it.body?.string().orEmpty() }
        } catch (e: IOException) {
            assumeTrue("No network: ${e.message}", false)
            return
        }
        val kex = keyExchange(body)
        Log.i("PQ-TLS-PROBE", "android=${Build.VERSION.RELEASE} sdk=${Build.VERSION.SDK_INT} kex=${kex ?: "absent"} pq=${kex?.let(::isPostQuantum) ?: false}")
        println("PQ-TLS-PROBE android=${Build.VERSION.RELEASE} sdk=${Build.VERSION.SDK_INT} kex=${kex ?: "absent"}")
        assumeTrue("Trace page returned no kex line", kex != null)
    }
}

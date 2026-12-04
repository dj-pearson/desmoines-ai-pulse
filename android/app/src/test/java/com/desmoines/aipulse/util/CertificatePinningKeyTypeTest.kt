package com.desmoines.aipulse.util

import okhttp3.CertificatePinner
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import java.io.ByteArrayInputStream
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.util.Base64

/**
 * WEB-SEC-087: Android pinning works for any key type.
 *
 * iOS rebuilt the SPKI from a table of four key types and got no hash for
 * anything else, which would have refused every Supabase request once the
 * chain moved to a post-quantum key. OkHttp's CertificatePinner hashes
 * `publicKey.encoded`, which the JDK returns as the DER SubjectPublicKeyInfo
 * for every algorithm it can parse, so Android should not have that bug. This
 * asserts it rather than assuming it, with the same two fixtures the iOS test
 * uses and the hashes openssl computes for them.
 *
 * The fixtures are self-signed certificates generated 2026-12-03 for tests
 * only. Not compiled in the session that wrote it (no Gradle in cloud
 * sessions); the Android CI run is the first execution.
 */
class CertificatePinningKeyTypeTest {

    private fun certificate(base64: String): X509Certificate =
        CertificateFactory.getInstance("X.509")
            .generateCertificate(ByteArrayInputStream(Base64.getDecoder().decode(base64))) as X509Certificate

    @Test
    fun `RSA-3072 pin equals the openssl SPKI hash`() {
        assertEquals(
            "sha256/kSuCCShH5YuYTG+1C7uCY181q2BlofRgApm+HUQWJ6o=",
            CertificatePinner.pin(certificate(RSA_3072)),
        )
    }

    @Test
    fun `Ed25519 pin equals the openssl SPKI hash`() {
        assertEquals(
            "sha256/6G0lKt3NSl6bqdWrBdv2ztwnqsUJ/ejPgqzHNs6frrA=",
            CertificatePinner.pin(certificate(ED25519)),
        )
    }

    private companion object {
        const val RSA_3072 =
            "MIIEHTCCAoWgAwIBAgIUGtvDv4iuQCGRBqeRSvtFDbfOdIIwDQYJKoZIhvcNAQELBQAwHjEc" +
            "MBoGA1UEAwwTcGluLWZpeHR1cmUtcnNhMzA3MjAeFw0yNjEyMDMxOTAwNDNaFw0zNjExMzAx" +
            "OTAwNDNaMB4xHDAaBgNVBAMME3Bpbi1maXh0dXJlLXJzYTMwNzIwggGiMA0GCSqGSIb3DQEB" +
            "AQUAA4IBjwAwggGKAoIBgQDXsj9NXWFHz7QcoWpwKvkz5njlD4VCZBpXneMT7LqeNIw5+04T" +
            "EKijTB0tNgrACNS6ZCVzwJOq3VITz7mhYrvZjTM6/98RNyd4XHgT7rIS9ez97ifR4nytzcbm" +
            "eSIGw8tEH+XH4AIRSVfRXnSi4PgWHv2eiL49VQt8bgRoEh0SgTbxaDV6BHbRWG9OPwuGOFaQ" +
            "U8jQDEtbLMApl3S0T6kusY7Sluc9iMAazRuMPwPsN4tL9iorJG6VE3fFpYkoEvxuek3H8Z2E" +
            "Mk4cR7JfESxfXu3eC93a6TdJEYCI+6e/M29eTHBy8tT3gs2XO5aBZS8bfWEndBLA02V537Jf" +
            "KCR54pJdLYej6HQEgPxwhFMXjJrN58rZ9ZS4bX0vHbLZRChJqYje2p7i1DP3b2caoSq54otF" +
            "Y40YqxVBbI+lDGtZxIt4gP0+Fb3NrcjGa59YqkZ095qdw3XSvbjXPBfYz7asRaibwzW4rofV" +
            "GdwiyBr6ggXI8g5eKOHDirfjMNXwGAkCAwEAAaNTMFEwHQYDVR0OBBYEFFEN8Yl1/hguvvkx" +
            "fHp6HbwlkMCjMB8GA1UdIwQYMBaAFFEN8Yl1/hguvvkxfHp6HbwlkMCjMA8GA1UdEwEB/wQF" +
            "MAMBAf8wDQYJKoZIhvcNAQELBQADggGBAAeV9MbbzIPCzklbI97SYGcWSZaKdfpNjsc1+nde" +
            "jGNCBdXJJp+noi+KqvVkfPIhS3+iVbv52y68iT2f9fv5KAh1yPI2WOv+MFAajXMOnAbGNonu" +
            "xLh5ynfMglIRLoo8aknPZIuuLlBj+023VFm2QELdGfADwY7xpiG/Ecr+UFTdyUb31TLUX21J" +
            "s8mjtL8N3rlketmtve6vaIs1lwy7e6HYzt6YE4mJBcpMKaPBCMGBey8YCb/mw8u8GTV5JH7s" +
            "g1q5vnr1f3IlsxARuXZGjj2iWCSR1bWOYOkWAbVAOTNJEs4YEvbiGvzoYgr3rxvk7oj77DG9" +
            "XWpOrF5Up07YMx4Xqtgmqk8cFp0qWTf7tQV9XnQWeBjg8p0SeYcaamTPunLIjUx74kaepj1z" +
            "rmilxga2DJ9+PHELoIwf3ljcvuOWsEmRF0lNR70d/SrkQZ79dnCLY3pVYcS/EIX7mGjVr4eu" +
            "TcwurmsvuIPXktCTrtNRrDRFEdONec9ftTc6hwATtg=="

        const val ED25519 =
            "MIIBUTCCAQOgAwIBAgIUeqEqvB5vfVjMMN3ltr+wQZ4uKGIwBQYDK2VwMB4xHDAaBgNVBAMM" +
            "E3Bpbi1maXh0dXJlLWVkMjU1MTkwHhcNMjYxMjAzMTkwMDQzWhcNMzYxMTMwMTkwMDQzWjAe" +
            "MRwwGgYDVQQDDBNwaW4tZml4dHVyZS1lZDI1NTE5MCowBQYDK2VwAyEAxNwv8kZySvjsomJf" +
            "0CHllulNsYNJ1oTAMQRZqdeexEmjUzBRMB0GA1UdDgQWBBQQTCiCAwIlz5SZDDOQwxDS55ur" +
            "wzAfBgNVHSMEGDAWgBQQTCiCAwIlz5SZDDOQwxDS55urwzAPBgNVHRMBAf8EBTADAQH/MAUG" +
            "AytlcANBALHSh/x8utSrrMrEGi3kXcWDUqhSuu84T7l0nyiPC5q9QTeZikVD6VhSipvwgaeF" +
            "766pRekHyFsIP8gdfZTOEgE="
    }
}

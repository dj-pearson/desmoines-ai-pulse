package com.desmoines.aipulse.util

/**
 * The policy versions a sign-up records as accepted. They must equal
 * src/lib/policyVersions.ts, the one place they are decided;
 * PolicyVersionsTest reads that file and fails when they differ.
 */
object PolicyVersions {
    const val TERMS = "2026-03-10"
    const val PRIVACY = "2025-11-25"

    val termsUrl: String get() = "${Config.SITE_URL}/terms"
    val privacyUrl: String get() = "${Config.SITE_URL}/privacy-policy"
}

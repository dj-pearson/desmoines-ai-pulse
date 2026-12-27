package com.desmoines.aipulse.util

/**
 * A failure whose sentence was written for the person reading it: a save limit,
 * a group code that has ended, a refusal from generate-itinerary.
 *
 * It is opt-in because the default is unsafe. Any other exception's message can
 * be supabase-kt's, which holds the request URL and the Authorization header
 * (see [SafeErrorText]).
 */
interface UserFacingError {
    val userMessage: String
}

/**
 * What to put on screen for this failure: its own sentence if it has one, the
 * connection message if nothing answered, and [fallback] for everything else.
 */
fun Throwable.userMessage(fallback: String): String = when {
    this is UserFacingError -> userMessage
    AuthErrorMapper.isNetwork(this) -> AuthErrorMapper.NETWORK_MESSAGE
    else -> fallback
}

package com.desmoines.aipulse.util

/**
 * The password rules the server enforces (supabase/config.toml), in the web's
 * words (src/lib/passwordStrength.ts). Each rule is shown while the person
 * types, so a refusal never names something the form didn't.
 */
object PasswordRules {
    const val MIN_LENGTH = 8
    const val MAX_LENGTH = 128

    /** GoTrue's lower_upper_letters_digits_symbols set. A space or an accented letter is not a symbol to it. */
    const val SYMBOLS = "!@#$%^&*()_+-=[]{};'\\:\"|<>?,./`~"

    const val EMPTY_MESSAGE = "Enter a password."
    const val TOO_LONG_MESSAGE = "Keep it under 128 characters."
    const val MISMATCH_MESSAGE = "The two passwords don't match."

    enum class Rule(val label: String, val message: String) {
        LENGTH("At least 8 characters", "Use at least 8 characters."),
        LOWERCASE("A lowercase letter", "Add a lowercase letter."),
        UPPERCASE("An uppercase letter", "Add an uppercase letter."),
        NUMBER("A number", "Add a number."),
        SYMBOL("A symbol, like ! or -", "Add a symbol, like ! or -."),
        ;

        fun isMet(password: String): Boolean = when (this) {
            LENGTH -> password.length >= MIN_LENGTH
            LOWERCASE -> password.any { it in 'a'..'z' }
            UPPERCASE -> password.any { it in 'A'..'Z' }
            NUMBER -> password.any { it in '0'..'9' }
            SYMBOL -> password.any { it in SYMBOLS }
        }
    }

    /** What to fix first, or null when the server will take [password]. */
    fun problem(password: String): String? = when {
        password.isEmpty() -> EMPTY_MESSAGE
        password.length > MAX_LENGTH -> TOO_LONG_MESSAGE
        else -> Rule.entries.firstOrNull { !it.isMet(password) }?.message
    }

    /** [problem], then whether the confirmation matches. */
    fun problem(password: String, confirmation: String): String? =
        problem(password) ?: if (password != confirmation) MISMATCH_MESSAGE else null
}

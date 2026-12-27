package com.desmoines.aipulse.util

import android.content.Context
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import android.os.Build
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import javax.inject.Inject
import javax.inject.Singleton
import kotlin.coroutines.resume
import kotlin.coroutines.suspendCoroutine

/**
 * Manages biometric authentication (fingerprint / face recognition) for quick app unlock.
 * Mirrors iOS BiometricAuthService.swift — prompts biometric on launch if enabled and session exists.
 *
 * Requires Class 3 (strong) biometrics for cryptographic security.
 */
@Singleton
class BiometricAuthService @Inject constructor(
    @param:ApplicationContext private val context: Context,
    private val secureStorage: SecureStorage,
) {

    companion object {
        // Declared on SecureStorage so its DEVICE_SETTING_KEYS allowlist and
        // this class cannot drift apart -- if they did, sign-out would go back
        // to silently clearing the lock.
        private const val KEY_BIOMETRIC_ENABLED = SecureStorage.KEY_BIOMETRIC_ENABLED
    }

    /**
     * Whether biometric auth is enabled by the user.
     */
    val isEnabled: Boolean
        get() = secureStorage.load(KEY_BIOMETRIC_ENABLED) == "true"

    /**
     * Whether strong biometric hardware is available and enrolled on this device.
     */
    val isAvailable: Boolean
        get() {
            val manager = BiometricManager.from(context)
            return manager.canAuthenticate(BIOMETRIC_STRONG) == BiometricManager.BIOMETRIC_SUCCESS
        }

    /**
     * Whether an unlock prompt can be presented at all, biometrics or PIN.
     *
     * AND-AUDIT-007 AC4. isAvailable asks only about strong biometrics, and a
     * user whose fingerprint sensor has failed or whose enrolment was wiped by an
     * OS update would fail that check while still having a working PIN. Gating
     * the lock on isAvailable alone is what leaves someone on a screen with no
     * way forward.
     */
    val canUnlock: Boolean
        get() {
            val manager = BiometricManager.from(context)
            return manager.canAuthenticate(unlockAuthenticators()) == BiometricManager.BIOMETRIC_SUCCESS
        }

    /**
     * The authenticator set to use for unlocking.
     *
     * BIOMETRIC_STRONG or DEVICE_CREDENTIAL is only a legal combination from API
     * 30. On 28 and 29 PromptInfo.Builder.build() throws
     * IllegalArgumentException for it, so those devices get biometrics with a
     * negative button and reach their PIN by signing out instead.
     */
    private fun unlockAuthenticators(): Int =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) BIOMETRIC_STRONG or DEVICE_CREDENTIAL
        else BIOMETRIC_STRONG

    /**
     * Human-readable status for the biometric hardware.
     */
    val statusMessage: String
        get() {
            val manager = BiometricManager.from(context)
            return when (manager.canAuthenticate(BIOMETRIC_STRONG)) {
                BiometricManager.BIOMETRIC_SUCCESS -> "Biometric authentication available"
                BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE -> "No biometric hardware"
                BiometricManager.BIOMETRIC_ERROR_HW_UNAVAILABLE -> "Biometric hardware unavailable"
                BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED -> "No biometrics enrolled"
                BiometricManager.BIOMETRIC_ERROR_SECURITY_UPDATE_REQUIRED -> "Security update required"
                BiometricManager.BIOMETRIC_STATUS_UNKNOWN -> "Biometric status unknown"
                else -> "Biometric unavailable"
            }
        }

    /** The phone can do it, but nobody has set up a fingerprint or face. */
    val needsEnrollment: Boolean
        get() = BiometricManager.from(context).canAuthenticate(BIOMETRIC_STRONG) ==
            BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED

    private val _enabledState by lazy { MutableStateFlow(isEnabled) }

    /** [isEnabled] as it changes, for the window flag that hides the app in Recents. */
    val enabledState: StateFlow<Boolean> get() = _enabledState.asStateFlow()

    // MARK: - Enable / Disable

    /**
     * Enables biometric auth. Must be called after a successful biometric prompt
     * so the user confirms they can authenticate before enabling.
     */
    fun enable() {
        secureStorage.save(KEY_BIOMETRIC_ENABLED, "true")
        _enabledState.value = true
        AppLogger.auth.info("Biometric auth enabled")
    }

    /**
     * Disables biometric auth and clears stored preference.
     */
    fun disable() {
        secureStorage.delete(KEY_BIOMETRIC_ENABLED)
        _enabledState.value = false
        AppLogger.auth.info("Biometric auth disabled")
    }

    // MARK: - Authenticate

    /**
     * Shows the system biometric prompt and suspends until the user authenticates or cancels.
     * Returns `true` if authentication succeeded, `false` otherwise.
     *
     * Must be called from a FragmentActivity (Compose activities extend ComponentActivity
     * which extends FragmentActivity).
     *
     * @param activity The current FragmentActivity for showing the prompt
     * @param title Title shown in the biometric dialog
     * @param subtitle Optional subtitle
     * @param negativeButtonText Text for the cancel/fallback button
     */
    suspend fun authenticate(
        activity: FragmentActivity,
        title: String = "Sign in to Des Moines Insider",
        subtitle: String? = "Use your fingerprint or face to unlock",
        negativeButtonText: String = "Use Password",
        allowDeviceCredential: Boolean = false,
    ): Boolean {
        // AND-AUDIT-007 AC4. When the caller will accept a PIN, availability has
        // to be judged on the same authenticator set the prompt will request -
        // otherwise a user with a broken sensor but a working PIN is turned away
        // before the prompt they could actually satisfy is ever shown.
        val authenticators = if (allowDeviceCredential) unlockAuthenticators() else BIOMETRIC_STRONG
        val useDeviceCredential = allowDeviceCredential && (authenticators and DEVICE_CREDENTIAL) != 0
        if (BiometricManager.from(context).canAuthenticate(authenticators) != BiometricManager.BIOMETRIC_SUCCESS) {
            AppLogger.auth.warning("Biometric auth not available: ${statusMessage}")
            return false
        }

        return suspendCoroutine { continuation ->
            val executor = ContextCompat.getMainExecutor(context)

            val callback = object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                    AppLogger.auth.info("Biometric authentication succeeded")
                    continuation.resume(true)
                }

                override fun onAuthenticationFailed() {
                    // Called on each failed attempt (e.g., wrong finger) but prompt stays open
                    AppLogger.auth.debug("Biometric authentication attempt failed")
                }

                override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                    when (errorCode) {
                        BiometricPrompt.ERROR_USER_CANCELED,
                        BiometricPrompt.ERROR_NEGATIVE_BUTTON,
                        BiometricPrompt.ERROR_CANCELED -> {
                            AppLogger.auth.debug("Biometric auth cancelled: $errString")
                        }
                        BiometricPrompt.ERROR_HW_UNAVAILABLE,
                        BiometricPrompt.ERROR_HW_NOT_PRESENT -> {
                            AppLogger.auth.warning("Biometric hardware not available: $errString")
                        }
                        BiometricPrompt.ERROR_NO_BIOMETRICS -> {
                            AppLogger.auth.warning("No biometrics enrolled on device: $errString")
                        }
                        BiometricPrompt.ERROR_LOCKOUT,
                        BiometricPrompt.ERROR_LOCKOUT_PERMANENT -> {
                            AppLogger.auth.warning("Biometric auth locked out: $errString")
                        }
                        BiometricPrompt.ERROR_TIMEOUT -> {
                            AppLogger.auth.debug("Biometric auth timed out")
                        }
                        BiometricPrompt.ERROR_NO_DEVICE_CREDENTIAL -> {
                            AppLogger.auth.warning("No device credential set: $errString")
                        }
                        BiometricPrompt.ERROR_VENDOR -> {
                            AppLogger.auth.error("Vendor-specific biometric error: $errString")
                        }
                        BiometricPrompt.ERROR_SECURITY_UPDATE_REQUIRED -> {
                            AppLogger.auth.warning("Security update required for biometrics: $errString")
                        }
                        BiometricPrompt.ERROR_NO_SPACE,
                        BiometricPrompt.ERROR_UNABLE_TO_PROCESS -> {
                            AppLogger.auth.error("Biometric processing error ($errorCode): $errString")
                        }
                        else -> {
                            AppLogger.auth.error("Unknown biometric error ($errorCode): $errString")
                        }
                    }
                    continuation.resume(false)
                }
            }

            val biometricPrompt = BiometricPrompt(activity, executor, callback)

            val promptInfoBuilder = BiometricPrompt.PromptInfo.Builder()
                .setTitle(title)
                .setAllowedAuthenticators(authenticators)
                .setConfirmationRequired(false)

            // setNegativeButtonText and DEVICE_CREDENTIAL are mutually exclusive:
            // build() throws IllegalArgumentException if both are set, because
            // the system supplies its own "Use PIN" affordance. Setting it
            // unconditionally would crash the unlock prompt on every API 30+
            // device, which is the whole point of adding the credential path.
            if (!useDeviceCredential) {
                promptInfoBuilder.setNegativeButtonText(negativeButtonText)
            }

            if (subtitle != null) {
                promptInfoBuilder.setSubtitle(subtitle)
            }

            biometricPrompt.authenticate(promptInfoBuilder.build())
        }
    }
}

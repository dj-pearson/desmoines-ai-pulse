package com.desmoines.aipulse.ui.screens.profile

import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.desmoines.aipulse.data.remote.AccountFunctions
import com.desmoines.aipulse.data.repository.AuthRepository
import com.desmoines.aipulse.ui.screens.auth.signInProviders
import com.desmoines.aipulse.util.AppLogger
import com.desmoines.aipulse.util.AuthAction
import com.desmoines.aipulse.util.AuthErrorMapper
import com.desmoines.aipulse.util.BiometricAuthService
import com.desmoines.aipulse.util.PasswordRules
import com.desmoines.aipulse.util.SafeErrorText
import com.desmoines.aipulse.util.SecondFactorGate
import com.desmoines.aipulse.util.suspendRunCatching
import dagger.hilt.android.lifecycle.HiltViewModel
import io.github.jan.supabase.auth.SignOutScope
import io.github.jan.supabase.auth.status.SessionStatus
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import javax.inject.Inject

/** What this phone can do about the app lock. */
enum class BiometricAvailability {
    AVAILABLE,

    /** The hardware is there and nobody has set up a fingerprint or face. */
    NOT_ENROLLED,
    UNAVAILABLE,
}

data class AccountSecurityState(
    val email: String = "",
    /** Provider ids as the auth server names them. */
    val signInMethods: List<String> = emptyList(),
    val isTwoStepOn: Boolean = false,

    /** A code has been emailed and the form for it is open. */
    val isChangingPassword: Boolean = false,
    val code: String = "",
    val newPassword: String = "",
    val confirmPassword: String = "",
    val isSendingCode: Boolean = false,
    val isSavingPassword: Boolean = false,
    val passwordError: String? = null,
    val passwordNotice: String? = null,

    val isSigningOutOthers: Boolean = false,
    val othersNotice: String? = null,
    val othersError: String? = null,
) {
    val hasPassword: Boolean get() = "email" in signInMethods

    // The form is in memory only and never in a log line.
    override fun toString(): String = "AccountSecurityState"
}

/** Settings > Account security. The Android side of the web's SecurityCheckup and AccountCredentials. */
@HiltViewModel
class AccountSecurityViewModel @Inject constructor(
    private val authRepository: AuthRepository,
    private val biometricAuthService: BiometricAuthService,
    private val secondFactorGate: SecondFactorGate,
    private val accountFunctions: AccountFunctions,
) : ViewModel() {

    private val _state = MutableStateFlow(AccountSecurityState())
    val state: StateFlow<AccountSecurityState> = _state.asStateFlow()

    private val _biometricAvailability = MutableStateFlow(BiometricAvailability.UNAVAILABLE)
    val biometricAvailability: StateFlow<BiometricAvailability> = _biometricAvailability.asStateFlow()

    private val _isBiometricEnabled = MutableStateFlow(false)
    val isBiometricEnabled: StateFlow<Boolean> = _isBiometricEnabled.asStateFlow()

    private var isPrompting = false
    private var userId: String? = null

    init {
        refreshBiometric()
        authRepository.sessionStatus?.let { sessionStatus ->
            viewModelScope.launch {
                sessionStatus.collect { status ->
                    when (status) {
                        is SessionStatus.Authenticated -> {
                            val user = status.session.user
                            if (user != null) {
                                if (user.id != userId) _state.value = AccountSecurityState()
                                userId = user.id
                                _state.update {
                                    it.copy(
                                        email = user.email.orEmpty(),
                                        signInMethods = signInProviders(user),
                                        isTwoStepOn = secondFactorGate.totpFactorId(status.session) != null,
                                    )
                                }
                            }
                        }
                        is SessionStatus.NotAuthenticated -> {
                            userId = null
                            _state.value = AccountSecurityState()
                        }
                        else -> Unit
                    }
                }
            }
        }
    }

    // MARK: - Biometric Lock

    /** Read again on every resume: the person may be coming back from Android's settings. */
    fun refreshBiometric() {
        _isBiometricEnabled.value = biometricAuthService.isEnabled
        _biometricAvailability.value = when {
            biometricAuthService.isAvailable -> BiometricAvailability.AVAILABLE
            biometricAuthService.needsEnrollment -> BiometricAvailability.NOT_ENROLLED
            else -> BiometricAvailability.UNAVAILABLE
        }
    }

    /**
     * Turn the app lock on or off after a biometric check, shown on [activity].
     * The same check guards both directions: turning the lock on proves it can
     * be opened again, and turning it off is something only its owner may do. A
     * cancelled prompt changes nothing and needs no message.
     */
    fun setBiometricEnabled(enabled: Boolean, activity: FragmentActivity) {
        if (isPrompting || enabled == _isBiometricEnabled.value) return
        isPrompting = true
        viewModelScope.launch {
            try {
                val confirmed = when {
                    enabled -> biometricAuthService.authenticate(
                        activity = activity,
                        title = "Turn on biometric unlock",
                        subtitle = "Confirm your fingerprint or face",
                        negativeButtonText = "Cancel",
                    )
                    // Nothing left on this phone can answer a prompt, so the
                    // lock isn't raised either (BiometricLockController.canLock)
                    // and the switch would otherwise be stuck on.
                    !biometricAuthService.canUnlock -> true
                    else -> biometricAuthService.authenticate(
                        activity = activity,
                        title = "Turn off biometric unlock",
                        subtitle = "Confirm it's you",
                        negativeButtonText = "Cancel",
                        allowDeviceCredential = true,
                    )
                }
                if (confirmed) {
                    if (enabled) biometricAuthService.enable() else biometricAuthService.disable()
                }
            } finally {
                isPrompting = false
                refreshBiometric()
            }
        }
    }

    // MARK: - Password

    fun setCode(value: String) = _state.update {
        it.copy(code = value.filter { c -> c in '0'..'9' }.take(CODE_LENGTH), passwordError = null)
    }

    fun setNewPassword(value: String) = _state.update { it.copy(newPassword = value, passwordError = null) }

    fun setConfirmPassword(value: String) = _state.update { it.copy(confirmPassword = value, passwordError = null) }

    /** Email the code a password change needs, and open the form for it. */
    fun sendPasswordCode() {
        if (_state.value.isSendingCode) return
        _state.update { it.copy(isSendingCode = true, passwordError = null, passwordNotice = null) }
        viewModelScope.launch {
            val result = authRepository.sendPasswordCode()
            _state.update { state ->
                result.fold(
                    onSuccess = {
                        state.copy(
                            isSendingCode = false,
                            isChangingPassword = true,
                            code = "",
                            passwordNotice = "We sent a code to ${state.email}.",
                        )
                    },
                    onFailure = {
                        state.copy(
                            isSendingCode = false,
                            passwordError = AuthErrorMapper.message(it, AuthAction.SEND_PASSWORD_CODE),
                        )
                    },
                )
            }
        }
    }

    fun cancelPasswordChange() = _state.update {
        it.copy(
            isChangingPassword = false,
            code = "",
            newPassword = "",
            confirmPassword = "",
            passwordError = null,
            passwordNotice = null,
        )
    }

    fun changePassword() {
        val form = _state.value
        if (form.isSavingPassword) return
        val problem = if (form.code.length != CODE_LENGTH) "Enter the six-digit code from the email."
        else PasswordRules.problem(form.newPassword, form.confirmPassword)
        if (problem != null) {
            _state.update { it.copy(passwordError = problem) }
            return
        }
        _state.update { it.copy(isSavingPassword = true, passwordError = null, passwordNotice = null) }
        viewModelScope.launch {
            authRepository.updatePassword(form.newPassword, nonce = form.code)
                .onFailure { error ->
                    _state.update {
                        it.copy(
                            isSavingPassword = false,
                            passwordError = AuthErrorMapper.message(error, AuthAction.SET_PASSWORD),
                        )
                    }
                }
                .onSuccess {
                    // A changed password is often a reaction to someone else
                    // having the old one, and changing it ends no session.
                    val othersOut = authRepository.signOut(SignOutScope.OTHERS).isSuccess
                    cancelPasswordChange()
                    _state.update {
                        it.copy(
                            isSavingPassword = false,
                            passwordNotice = if (othersOut) PASSWORD_CHANGED else PASSWORD_CHANGED_OTHERS_STAY,
                        )
                    }
                    notifyPasswordChanged()
                }
        }
    }

    /** The "your password was changed" email the web sends. Its failure changes nothing here. */
    private suspend fun notifyPasswordChanged() {
        suspendRunCatching {
            accountFunctions.invoke(
                "send-security-notification",
                buildJsonObject { put("event_type", "password_changed") },
            )
        }.onFailure { AppLogger.auth.warning("Security notice failed: ${SafeErrorText.describe(it)}") }
    }

    /** For an account that only signs in with Google or Apple. Goes through the reset email. */
    fun requestPasswordLink() {
        val email = _state.value.email
        if (email.isEmpty() || _state.value.isSendingCode) return
        _state.update { it.copy(isSendingCode = true, passwordError = null, passwordNotice = null) }
        viewModelScope.launch {
            val result = authRepository.resetPassword(email)
            _state.update { state ->
                result.fold(
                    onSuccess = {
                        state.copy(isSendingCode = false, passwordNotice = "A link to set a password is on its way to $email.")
                    },
                    onFailure = {
                        state.copy(
                            isSendingCode = false,
                            passwordError = AuthErrorMapper.message(it, AuthAction.RESET_PASSWORD),
                        )
                    },
                )
            }
        }
    }

    // MARK: - Other Devices

    fun signOutOtherDevices() {
        if (_state.value.isSigningOutOthers) return
        _state.update { it.copy(isSigningOutOthers = true, othersNotice = null, othersError = null) }
        viewModelScope.launch {
            val signedOut = authRepository.signOut(SignOutScope.OTHERS).isSuccess
            _state.update {
                it.copy(
                    isSigningOutOthers = false,
                    othersNotice = OTHERS_SIGNED_OUT.takeIf { signedOut },
                    othersError = OTHERS_FAILED.takeUnless { signedOut },
                )
            }
        }
    }

    companion object {
        const val CODE_LENGTH = 6
        const val PASSWORD_CHANGED = "Password changed. Your other devices have to sign in again."
        const val PASSWORD_CHANGED_OTHERS_STAY =
            "Password changed, but we couldn't sign out your other devices. They may stay signed in until " +
                "their sessions expire. Try Sign out other devices below."
        const val OTHERS_SIGNED_OUT =
            "Every other browser and app now has to sign in again. This one stays signed in."
        const val OTHERS_FAILED =
            "Couldn't sign out your other devices, so they may still be signed in. Try again in a moment."
    }
}

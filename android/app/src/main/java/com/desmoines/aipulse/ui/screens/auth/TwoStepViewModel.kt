package com.desmoines.aipulse.ui.screens.auth

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.desmoines.aipulse.data.remote.TwoStepChallenge
import com.desmoines.aipulse.data.repository.AuthRepository
import com.desmoines.aipulse.util.AuthAction
import com.desmoines.aipulse.util.AuthErrorMapper
import com.desmoines.aipulse.util.SafeErrorText
import com.desmoines.aipulse.util.SecondFactorGate
import dagger.hilt.android.lifecycle.HiltViewModel
import io.github.jan.supabase.auth.SignOutScope
import io.github.jan.supabase.auth.status.SessionStatus
import io.github.jan.supabase.exceptions.RestException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

data class TwoStepState(
    /** The session has proved the password and still owes the code. */
    val isOwed: Boolean = false,
    val code: String = "",
    val isVerifying: Boolean = false,
    val errorMessage: String? = null,
)

/**
 * The code a two-step account owes after its password. MainActivity draws
 * TwoStepScreen instead of the app while [TwoStepState.isOwed].
 *
 * Entering the code replaces the session with an aal2 one, and that status is
 * what clears [TwoStepState.isOwed]; nothing here decides it separately.
 */
@HiltViewModel
class TwoStepViewModel @Inject constructor(
    private val authRepository: AuthRepository,
    private val secondFactorGate: SecondFactorGate,
) : ViewModel() {

    private val _state = MutableStateFlow(TwoStepState())
    val state: StateFlow<TwoStepState> = _state.asStateFlow()

    private var factorId: String? = null
    private var challenge: TwoStepChallenge? = null

    init {
        authRepository.sessionStatus?.let { sessionStatus ->
            viewModelScope.launch {
                sessionStatus.collect { status ->
                    when (status) {
                        is SessionStatus.Authenticated -> {
                            val owed = secondFactorGate.isOwed(status.session)
                            factorId = secondFactorGate.totpFactorId(status.session).takeIf { owed }
                            if (owed) _state.update { it.copy(isOwed = true) } else clear()
                        }
                        is SessionStatus.NotAuthenticated -> clear()
                        // A refresh that couldn't reach the server changes nothing.
                        else -> Unit
                    }
                }
            }
        }
    }

    private fun clear() {
        factorId = null
        challenge = null
        _state.value = TwoStepState()
    }

    /** Digits only, so a pasted "123 456" works. The sixth digit submits. */
    fun setCode(value: String) {
        if (_state.value.isVerifying) return
        val digits = value.filter { it in '0'..'9' }.take(CODE_LENGTH)
        val completed = digits.length == CODE_LENGTH && digits != _state.value.code
        _state.update { it.copy(code = digits, errorMessage = null) }
        if (completed) submit()
    }

    fun submit() {
        val factor = factorId ?: return
        val code = _state.value.code
        if (_state.value.isVerifying) return
        if (code.length != CODE_LENGTH) {
            _state.update { it.copy(errorMessage = "Enter the six-digit code from your authenticator app.") }
            return
        }
        _state.update { it.copy(isVerifying = true, errorMessage = null) }
        viewModelScope.launch {
            var result = verify(factor, code)
            // The challenge ran out, which says nothing about the code.
            if (result.exceptionOrNull()?.let(::isChallengeExpired) == true) {
                challenge = null
                result = verify(factor, code)
            }
            result.onFailure { error ->
                if (isChallengeExpired(error)) challenge = null
                _state.update {
                    it.copy(code = "", errorMessage = AuthErrorMapper.message(error, AuthAction.TWO_STEP))
                }
            }
            _state.update { it.copy(isVerifying = false) }
        }
    }

    private suspend fun verify(factor: String, code: String): Result<Unit> {
        val open = challenge?.takeIf { it.factorId == factor && it.expiresAtMillis > System.currentTimeMillis() }
            ?: authRepository.startTwoStep(factor).getOrElse { return Result.failure(it) }
        challenge = open
        return authRepository.verifyTwoStep(open, code)
    }

    private fun isChallengeExpired(error: Throwable): Boolean =
        error is RestException && SafeErrorText.codeOf(error) == AuthErrorMapper.MFA_CHALLENGE_EXPIRED

    /** Leave this phone's half-finished sign-in; the account's other sessions stay. */
    fun useDifferentAccount() {
        viewModelScope.launch {
            authRepository.signOut(SignOutScope.LOCAL).onFailure { error ->
                _state.update { it.copy(errorMessage = AuthErrorMapper.message(error, AuthAction.SIGN_OUT)) }
            }
        }
    }

    companion object {
        const val CODE_LENGTH = 6
    }
}

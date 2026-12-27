package com.desmoines.aipulse.ui.screens.auth

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.desmoines.aipulse.data.repository.AuthRepository
import com.desmoines.aipulse.util.AuthAction
import com.desmoines.aipulse.util.AuthErrorMapper
import com.desmoines.aipulse.util.SecondFactorGate
import dagger.hilt.android.lifecycle.HiltViewModel
import io.github.jan.supabase.auth.SignOutScope
import io.github.jan.supabase.auth.status.SessionStatus
import io.github.jan.supabase.auth.user.UserInfo
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import javax.inject.Inject

data class FinishSetupState(
    val isNeeded: Boolean = false,
    val showErrors: Boolean = false,
    val isSaving: Boolean = false,
    val errorMessage: String? = null,
)

/**
 * The one-time age and terms question for a Google or Apple account. Those
 * sign-ins never show the sign-up form, so the account would otherwise have no
 * record of either.
 *
 * Asked only when the account has no terms row. When that can't be read the
 * person is let in and the next launch asks again.
 */
@HiltViewModel
class FinishSetupViewModel @Inject constructor(
    private val authRepository: AuthRepository,
    private val secondFactorGate: SecondFactorGate,
) : ViewModel() {

    private val _state = MutableStateFlow(FinishSetupState())
    val state: StateFlow<FinishSetupState> = _state.asStateFlow()

    /** The account already checked in this process, so a token refresh doesn't ask again. */
    private var checkedUserId: String? = null

    init {
        authRepository.sessionStatus?.let { sessionStatus ->
            viewModelScope.launch {
                sessionStatus.collect { status ->
                    when (status) {
                        is SessionStatus.Authenticated -> {
                            val user = status.session.user
                            if (user != null && user.id != checkedUserId && !secondFactorGate.isOwed(status.session)) {
                                checkedUserId = user.id
                                _state.value = FinishSetupState()
                                if (mayLackTerms(user)) check(user.id)
                            }
                        }
                        is SessionStatus.NotAuthenticated -> {
                            checkedUserId = null
                            _state.value = FinishSetupState()
                        }
                        else -> Unit
                    }
                }
            }
        }
    }

    private fun check(userId: String) {
        viewModelScope.launch {
            val accepted = authRepository.hasAcceptedTerms(userId).getOrDefault(true)
            if (checkedUserId == userId && !accepted) _state.update { it.copy(isNeeded = true) }
        }
    }

    fun finish(isAtLeast13: Boolean, acceptsTerms: Boolean, marketingEmail: Boolean, personalization: Boolean) {
        val userId = checkedUserId ?: return
        if (_state.value.isSaving) return
        if (!isAtLeast13 || !acceptsTerms) {
            _state.update { it.copy(showErrors = true, errorMessage = null) }
            return
        }
        _state.update { it.copy(isSaving = true, errorMessage = null) }
        viewModelScope.launch {
            val result = authRepository.finishOAuthSetup(userId, marketingEmail, personalization)
            if (checkedUserId != userId) return@launch
            result
                .onSuccess { _state.value = FinishSetupState() }
                .onFailure { error ->
                    _state.update {
                        it.copy(
                            isSaving = false,
                            errorMessage = AuthErrorMapper.message(error, AuthAction.FINISH_SETUP),
                        )
                    }
                }
        }
    }

    fun signOut() {
        viewModelScope.launch {
            authRepository.signOut(SignOutScope.LOCAL).onFailure { error ->
                _state.update { it.copy(errorMessage = AuthErrorMapper.message(error, AuthAction.SIGN_OUT)) }
            }
        }
    }

    companion object {
        private val OAUTH_PROVIDERS = setOf("google", "apple")

        /**
         * A Google or Apple account whose sign-up metadata doesn't already hold
         * the consent block the email form sends.
         */
        internal fun mayLackTerms(user: UserInfo): Boolean {
            val consent = user.userMetadata?.get("consent") as? JsonObject
            if ((consent?.get("terms_accepted") as? JsonPrimitive)?.booleanOrNull == true) return false
            val providers = signInProviders(user)
            return providers.any { it in OAUTH_PROVIDERS }
        }
    }
}

/** Every provider linked to [user], as the auth server names them ("email", "google", "apple"). */
internal fun signInProviders(user: UserInfo): List<String> {
    val listed = (user.appMetadata?.get("providers") as? JsonArray)
        ?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull }
        .orEmpty()
    return (listed + user.identities.orEmpty().map { it.provider }).distinct()
}

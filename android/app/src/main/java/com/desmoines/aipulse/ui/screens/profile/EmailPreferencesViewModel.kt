package com.desmoines.aipulse.ui.screens.profile

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.desmoines.aipulse.data.repository.AuthRepository
import com.desmoines.aipulse.util.SecondFactorGate
import dagger.hilt.android.lifecycle.HiltViewModel
import io.github.jan.supabase.auth.status.SessionStatus
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

/**
 * One switch stored on the account. [enabled] is null until the stored value has been read, and
 * a failed read keeps it null: showing "off" for "couldn't tell" would say
 * someone had opted out when they had not.
 */
data class PreferenceSwitch(
    val enabled: Boolean? = null,
    val loadFailed: Boolean = false,
    val isSaving: Boolean = false,
    val error: String? = null,
) {
    val canToggle: Boolean get() = enabled != null && !isSaving
}

data class EmailPreferencesState(
    /** user_email_preferences.weekly_digest_enabled: the Sunday email. */
    val weekly: PreferenceSwitch = PreferenceSwitch(),
    /** communication_preferences.email_notifications: everything else that isn't about security. */
    val account: PreferenceSwitch = PreferenceSwitch(),
)

/**
 * The two email switches in Settings, the same two as iOS and the web. There
 * used to be one, labelled "event updates and newsletters", that wrote only the
 * second key; the weekly digest reads the first, so turning it off here did not
 * stop the Sunday email.
 */
@HiltViewModel
class EmailPreferencesViewModel @Inject constructor(
    private val authRepository: AuthRepository,
    private val secondFactorGate: SecondFactorGate,
) : ViewModel() {

    private val _state = MutableStateFlow(EmailPreferencesState())
    val state: StateFlow<EmailPreferencesState> = _state.asStateFlow()

    private var userId: String? = null

    init {
        authRepository.sessionStatus?.let { sessionStatus ->
            viewModelScope.launch {
                sessionStatus.collect { status ->
                    when (status) {
                        is SessionStatus.Authenticated -> {
                            val id = status.session.user?.id?.takeUnless { secondFactorGate.isOwed(status.session) }
                            if (id != userId) {
                                reset(id)
                                if (id != null) {
                                    loadWeekly()
                                    loadAccount()
                                }
                            }
                        }
                        is SessionStatus.NotAuthenticated -> reset(null)
                        else -> Unit
                    }
                }
            }
        }
    }

    private fun reset(id: String?) {
        userId = id
        _state.value = EmailPreferencesState()
    }

    fun loadWeekly() = load(::updateWeekly, authRepository::isWeeklyDigestEnabled)

    fun loadAccount() = load(::updateAccount, authRepository::isEmailMarketingAllowed)

    fun setWeekly(enabled: Boolean) =
        save(enabled, _state.value.weekly, ::updateWeekly, authRepository::setWeeklyDigestEnabled)

    fun setAccount(enabled: Boolean) =
        save(enabled, _state.value.account, ::updateAccount, authRepository::setEmailMarketingAllowed)

    private fun load(
        update: ((PreferenceSwitch) -> PreferenceSwitch) -> Unit,
        read: suspend (String) -> Result<Boolean>,
    ) {
        val id = userId ?: return
        update { PreferenceSwitch() }
        viewModelScope.launch {
            val result = read(id)
            if (id != userId) return@launch
            update {
                result.fold(
                    onSuccess = { PreferenceSwitch(enabled = it) },
                    onFailure = { PreferenceSwitch(loadFailed = true) },
                )
            }
        }
    }

    /** Move at once, then put it back with a reason if the write fails. */
    private fun save(
        enabled: Boolean,
        current: PreferenceSwitch,
        update: ((PreferenceSwitch) -> PreferenceSwitch) -> Unit,
        write: suspend (String, Boolean) -> Result<Unit>,
    ) {
        val id = userId ?: return
        if (!current.canToggle || current.enabled == enabled) return
        update { it.copy(enabled = enabled, isSaving = true, error = null) }
        viewModelScope.launch {
            val result = write(id, enabled)
            if (id != userId) return@launch
            update {
                if (result.isSuccess) it.copy(isSaving = false)
                else it.copy(enabled = current.enabled, isSaving = false, error = SAVE_FAILED_MESSAGE)
            }
        }
    }

    private fun updateWeekly(change: (PreferenceSwitch) -> PreferenceSwitch) =
        _state.update { it.copy(weekly = change(it.weekly)) }

    private fun updateAccount(change: (PreferenceSwitch) -> PreferenceSwitch) =
        _state.update { it.copy(account = change(it.account)) }

    companion object {
        const val SAVE_FAILED_MESSAGE = "Couldn't update your email preference. Try again."
    }
}

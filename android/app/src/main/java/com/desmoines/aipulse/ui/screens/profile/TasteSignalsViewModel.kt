package com.desmoines.aipulse.ui.screens.profile

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.desmoines.aipulse.data.model.TasteSignal
import com.desmoines.aipulse.data.repository.AuthRepository
import com.desmoines.aipulse.data.repository.TasteSignalsRepository
import com.desmoines.aipulse.util.SecondFactorGate
import dagger.hilt.android.lifecycle.HiltViewModel
import io.github.jan.supabase.auth.status.SessionStatus
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

data class TasteSignalsState(
    val load: Load = Load.CHECKING,
    val signals: List<TasteSignal> = emptyList(),
    val isRemoving: Boolean = false,
    val message: String? = null,
) {
    enum class Load { CHECKING, READY, FAILED, NOT_SUPPORTED }

    /**
     * Settings shows the link once the backend has answered. A failed read
     * keeps it, since the screen can say so and offer Retry; a backend without
     * the function never gets one.
     */
    val showsLink: Boolean get() = load == Load.READY || load == Load.FAILED
}

/** "What shapes your picks". Shared by Settings, which needs the link check, and the screen itself. */
@HiltViewModel
class TasteSignalsViewModel @Inject constructor(
    private val repository: TasteSignalsRepository,
    private val authRepository: AuthRepository,
    private val secondFactorGate: SecondFactorGate,
) : ViewModel() {

    private val _state = MutableStateFlow(TasteSignalsState())
    val state: StateFlow<TasteSignalsState> = _state.asStateFlow()

    private var userId: String? = null

    init {
        authRepository.sessionStatus?.let { sessionStatus ->
            viewModelScope.launch {
                sessionStatus.collect { status ->
                    when (status) {
                        is SessionStatus.Authenticated -> {
                            val id = status.session.user?.id?.takeUnless { secondFactorGate.isOwed(status.session) }
                            if (id != userId) {
                                userId = id
                                load()
                            }
                        }
                        is SessionStatus.NotAuthenticated -> {
                            userId = null
                            _state.value = TasteSignalsState()
                        }
                        else -> Unit
                    }
                }
            }
        }
    }

    fun load() {
        _state.value = TasteSignalsState()
        val id = userId ?: return
        viewModelScope.launch {
            val result = repository.fetch()
            if (id != userId) return@launch
            _state.value = result.fold(
                onSuccess = { signals ->
                    if (signals == null) TasteSignalsState(load = TasteSignalsState.Load.NOT_SUPPORTED)
                    else TasteSignalsState(load = TasteSignalsState.Load.READY, signals = signals)
                },
                onFailure = { TasteSignalsState(load = TasteSignalsState.Load.FAILED) },
            )
        }
    }

    fun remove(signal: TasteSignal) = forget(signal.category) { it - signal }

    fun clearAll() = forget(null) { emptyList() }

    fun dismissMessage() = _state.update { it.copy(message = null) }

    /** Gone at once, and back with a message if the server didn't take it. */
    private fun forget(category: String?, change: (List<TasteSignal>) -> List<TasteSignal>) {
        val before = _state.value
        val id = userId
        if (before.isRemoving || before.load != TasteSignalsState.Load.READY) return
        _state.value = before.copy(signals = change(before.signals), isRemoving = true, message = null)
        viewModelScope.launch {
            val result = repository.forget(category)
            if (id != userId) return@launch
            _state.update {
                if (result.isSuccess) it.copy(isRemoving = false)
                else it.copy(signals = before.signals, isRemoving = false, message = REMOVE_FAILED_MESSAGE)
            }
        }
    }

    companion object {
        const val REMOVE_FAILED_MESSAGE = "Couldn't remove that. Nothing changed. Try again."
    }
}

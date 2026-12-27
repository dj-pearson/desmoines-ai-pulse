package com.desmoines.aipulse.ui.screens.restaurants

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.desmoines.aipulse.data.model.AreaFollows
import com.desmoines.aipulse.data.model.LEDGER_BLURB
import com.desmoines.aipulse.data.model.LedgerEntry
import com.desmoines.aipulse.data.model.LedgerKind
import com.desmoines.aipulse.data.model.RestaurantArea
import com.desmoines.aipulse.data.model.ledgerSummary
import com.desmoines.aipulse.data.repository.AreaFollowsStore
import com.desmoines.aipulse.data.repository.RestaurantLedgerRepository
import com.desmoines.aipulse.util.EventSlug
import com.desmoines.aipulse.util.NetworkMonitor
import com.desmoines.aipulse.util.RECONNECT_DEBOUNCE_MS
import com.desmoines.aipulse.util.onReconnect
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.LocalDate
import javax.inject.Inject

/** What the server said when asked for the ledger. */
sealed interface LedgerLoad {
    data object Loading : LedgerLoad
    data class Ready(val entries: List<LedgerEntry>) : LedgerLoad

    /** The request failed and there is nothing to show. */
    data object Failed : LedgerLoad

    /** The server doesn't have the ledger yet. */
    data object Missing : LedgerLoad
}

data class RestaurantLedgerState(
    val load: LedgerLoad = LedgerLoad.Loading,
    val isRefreshing: Boolean = false,
    /** A refresh failed; the entries on screen are from before it. */
    val isStale: Boolean = false,
    /** Null shows every kind. */
    val kind: LedgerKind? = null,
    val areas: Set<RestaurantArea> = emptySet(),
    val followed: Set<RestaurantArea> = emptySet(),
    /** Entries in the followed areas that were not here last time, for this visit. */
    val newKeys: Set<String> = emptySet(),
    /** Today in Des Moines when the list was loaded. */
    val today: LocalDate = LocalDate.ofEpochDay(0),
) {
    val entries: List<LedgerEntry>
        get() = (load as? LedgerLoad.Ready)?.entries.orEmpty().filter { (kind == null || it.kind == kind) && it.isIn(areas) }

    val isFiltered: Boolean get() = kind != null || areas.isNotEmpty()
    val isFollowingSelection: Boolean get() = areas.isNotEmpty() && areas == followed

    val countText: String get() = "${entries.size} ${if (entries.size == 1) "place" else "places"}"

    /** The areas picked, for a button: named up to two, then counted. */
    val areasLabel: String
        get() = if (areas.size > 2) "${areas.size} areas" else areas.sorted().joinToString(" and ") { it.label }
}

/** The openings and closings list: kind and area filters, and following an area. */
@HiltViewModel
class RestaurantLedgerViewModel @Inject constructor(
    private val repository: RestaurantLedgerRepository,
    private val followsStore: AreaFollowsStore,
    networkMonitor: NetworkMonitor,
) : ViewModel() {

    internal var clock: () -> Instant = Instant::now

    private val _state = MutableStateFlow(RestaurantLedgerState())
    val state: StateFlow<RestaurantLedgerState> = _state.asStateFlow()

    private var loadJob: Job? = null

    init {
        viewModelScope.launch {
            // Someone who follows Ankeny opens this to see Ankeny.
            val followed = followsStore.follows.first().areas
            _state.update { it.copy(areas = followed, followed = followed) }
            load(forceRefresh = false)
        }
        viewModelScope.launch {
            networkMonitor.isConnected.onReconnect().collect {
                delay(RECONNECT_DEBOUNCE_MS)
                if (_state.value.load is LedgerLoad.Failed || _state.value.isStale) refresh()
            }
        }
    }

    fun refresh() {
        _state.update {
            val hasEntries = it.load is LedgerLoad.Ready
            it.copy(isRefreshing = hasEntries, load = if (hasEntries) it.load else LedgerLoad.Loading)
        }
        load(forceRefresh = true)
    }

    private fun load(forceRefresh: Boolean) {
        loadJob?.cancel()
        loadJob = viewModelScope.launch {
            repository.fetch(forceRefresh)
                .onSuccess { entries ->
                    if (entries == null) {
                        _state.update { it.copy(load = LedgerLoad.Missing, isRefreshing = false) }
                    } else {
                        show(entries)
                    }
                }
                .onFailure {
                    _state.update {
                        val hasEntries = it.load is LedgerLoad.Ready
                        it.copy(
                            load = if (hasEntries) it.load else LedgerLoad.Failed,
                            isStale = hasEntries,
                            isRefreshing = false,
                        )
                    }
                }
        }
    }

    private suspend fun show(entries: List<LedgerEntry>) {
        val follows = followsStore.follows.first()
        _state.update {
            it.copy(
                load = LedgerLoad.Ready(entries),
                isRefreshing = false,
                isStale = false,
                newKeys = it.newKeys + follows.unseen(entries),
                today = clock().atZone(EventSlug.CENTRAL).toLocalDate(),
            )
        }
        // They are on screen now. "New" stays on them until this visit ends.
        if (follows.areas.isNotEmpty()) followsStore.markSeen(entries.keys())
    }

    fun setKind(kind: LedgerKind?) = _state.update { it.copy(kind = kind) }

    fun toggleArea(area: RestaurantArea) =
        _state.update { it.copy(areas = if (area in it.areas) it.areas - area else it.areas + area) }

    fun clearFilters() = _state.update { it.copy(kind = null, areas = emptySet()) }

    /** Follows the areas picked. What is listed now is not news; what comes next is. */
    fun followSelection() = setFollowed(_state.value.areas)

    fun stopFollowing() = setFollowed(emptySet())

    private fun setFollowed(areas: Set<RestaurantArea>) {
        val entries = (_state.value.load as? LedgerLoad.Ready)?.entries ?: return
        _state.update { it.copy(followed = areas, newKeys = if (areas.isEmpty()) emptySet() else it.newKeys) }
        viewModelScope.launch { followsStore.follow(areas, entries.keys()) }
    }

    private fun List<LedgerEntry>.keys(): Set<String> = mapTo(mutableSetOf()) { it.key }
}

/** The Dining list's way in: one line saying what is new. Null when the server has no ledger. */
@HiltViewModel
class LedgerSummaryViewModel @Inject constructor(
    private val repository: RestaurantLedgerRepository,
    followsStore: AreaFollowsStore,
) : ViewModel() {

    internal var clock: () -> Instant = Instant::now

    private val entries = MutableStateFlow<Result<List<LedgerEntry>?>?>(null)

    val summary: StateFlow<String?> = combine(entries, followsStore.follows) { answer, follows: AreaFollows ->
        val isMissing = answer?.isSuccess == true && answer.getOrNull() == null
        if (isMissing) null else ledgerSummary(answer?.getOrNull(), follows, clock())
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), LEDGER_BLURB)

    /** Called each time the Dining list appears; the repository keeps the answer for a few minutes. */
    fun load() {
        viewModelScope.launch {
            val answer = repository.fetch()
            // A failed repeat keeps the last answer.
            if (answer.isSuccess || entries.value == null) entries.value = answer
        }
    }
}

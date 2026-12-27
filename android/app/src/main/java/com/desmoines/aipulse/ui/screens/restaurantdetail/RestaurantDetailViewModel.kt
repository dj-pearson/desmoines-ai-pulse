package com.desmoines.aipulse.ui.screens.restaurantdetail

import android.content.Intent
import android.net.Uri
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.desmoines.aipulse.data.model.Restaurant
import com.desmoines.aipulse.data.remote.BillingService
import com.desmoines.aipulse.data.remote.EntityNotFoundException
import com.desmoines.aipulse.data.remote.ReportLimitException
import com.desmoines.aipulse.data.repository.AuthRepository
import com.desmoines.aipulse.data.repository.FavoritesRepository
import com.desmoines.aipulse.data.repository.RestaurantsRepository
import com.desmoines.aipulse.ui.components.DetailLoadState
import com.desmoines.aipulse.util.LocationService
import com.desmoines.aipulse.util.NetworkMonitor
import com.desmoines.aipulse.util.PlaceShareLinks
import com.desmoines.aipulse.util.RECONNECT_DEBOUNCE_MS
import com.desmoines.aipulse.util.onReconnect
import com.desmoines.aipulse.util.userMessage
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject
import java.util.Locale

/** The "Has this place closed?" dialog. */
data class ClosureReportState(
    val isOpen: Boolean = false,
    val note: String = "",
    val isSending: Boolean = false,
    val sentMessage: String? = null,
    val error: String? = null,
) {
    companion object {
        const val MAX_NOTE = 500
        const val FAILED = "We couldn't send that. Please try again in a minute."

        fun sent(name: String): String =
            "Thanks. We received your report and will check $name. The listing hasn't been changed."
    }
}

/**
 * ViewModel for the Restaurant Detail screen.
 * Mirrors iOS RestaurantDetailView.swift logic.
 */
@HiltViewModel
class RestaurantDetailViewModel @Inject constructor(
    private val restaurantsRepository: RestaurantsRepository,
    private val locationService: LocationService,
    private val favoritesRepository: FavoritesRepository,
    private val authRepository: AuthRepository,
    private val billingService: BillingService,
    private val networkMonitor: NetworkMonitor,
) : ViewModel() {

    private val _state = MutableStateFlow<DetailLoadState<Restaurant>>(DetailLoadState.Loading())
    val state: StateFlow<DetailLoadState<Restaurant>> = _state.asStateFlow()

    private val _report = MutableStateFlow(ClosureReportState())
    val report: StateFlow<ClosureReportState> = _report.asStateFlow()

    private val restaurant: Restaurant? get() = _state.value.itemOrPreview

    private var requestedId: String? = null
    private var loadJob: Job? = null

    private val _isFavorited = MutableStateFlow(false)
    val isFavorited: StateFlow<Boolean> = _isFavorited.asStateFlow()

    private val _favoriteError = MutableStateFlow<String?>(null)
    val favoriteError: StateFlow<String?> = _favoriteError.asStateFlow()

    init {
        viewModelScope.launch {
            networkMonitor.isConnected.onReconnect().collect {
                delay(RECONNECT_DEBOUNCE_MS)
                val current = _state.value
                val incomplete = current is DetailLoadState.Failed ||
                    (current is DetailLoadState.Loaded && current.isSavedCopy)
                if (incomplete && networkMonitor.isConnected.value) retry()
            }
        }
    }

    /** Shows the best saved copy at once, then the full row, or says why there is none. */
    fun loadRestaurant(id: String) {
        val current = restaurant.takeIf { requestedId == id }
        requestedId = id
        loadJob?.cancel()
        _state.value = DetailLoadState.Loading(current)
        loadJob = viewModelScope.launch {
            if (current == null) {
                restaurantsRepository.cachedRestaurant(id)?.let { _state.value = DetailLoadState.Loading(it) }
            }
            restaurantsRepository.fetchRestaurant(id)
                .onSuccess {
                    _state.value = DetailLoadState.Loaded(it, isSavedCopy = !networkMonitor.isConnected.value)
                    refreshFavoriteState(it.id)
                }
                .onFailure { error ->
                    // No such row is an answer from the server. Anything else (no
                    // signal, a timeout, a 500) falls back to the saved copy, labelled.
                    _state.value = when {
                        error is EntityNotFoundException -> DetailLoadState.NotFound
                        else -> restaurantsRepository.cachedRestaurant(id)
                            ?.let { DetailLoadState.Loaded(it, isSavedCopy = true) }
                            ?: DetailLoadState.Failed
                    }
                    restaurant?.let { refreshFavoriteState(it.id) }
                }
        }
    }

    fun retry() {
        requestedId?.let(::loadRestaurant)
    }

    // region Closure report

    fun openReport() {
        _report.value = ClosureReportState(isOpen = true)
    }

    fun dismissReport() {
        if (!_report.value.isSending) _report.value = ClosureReportState()
    }

    fun setReportNote(note: String) {
        if (note.length <= ClosureReportState.MAX_NOTE) _report.update { it.copy(note = note) }
    }

    /** Sends the report. The listing itself is never changed from here, and the reply says so. */
    fun sendReport() {
        val place = restaurant ?: return
        if (_report.value.isSending || _report.value.sentMessage != null) return
        _report.update { it.copy(isSending = true, error = null) }
        viewModelScope.launch {
            val note = _report.value.note.trim().ifEmpty { null }
            val result = restaurantsRepository.reportClosed(place.id, note)
            val error = result.exceptionOrNull()
            _report.update {
                when {
                    result.isSuccess -> it.copy(isSending = false, sentMessage = ClosureReportState.sent(place.name))
                    error is ReportLimitException ->
                        it.copy(isSending = false, error = error.userMessage.ifBlank { ClosureReportState.FAILED })
                    else -> it.copy(isSending = false, error = ClosureReportState.FAILED)
                }
            }
        }
    }

    // endregion

    /**
     * Reads the persisted favorite state for [restaurantId].
     *
     * Until this was wired the heart was a local boolean that flipped on tap and
     * reset the moment the screen was reopened, so every save from a detail
     * screen was silently discarded.
     */
    private fun refreshFavoriteState(restaurantId: String) {
        val userId = authRepository.currentUserId
        if (userId == null) {
            _isFavorited.value = false
            return
        }
        viewModelScope.launch {
            favoritesRepository.loadFavorites(userId).onSuccess { state ->
                _isFavorited.value = restaurantId in state.favoriteRestaurantIds
            }
        }
    }

    fun toggleFavorite() {
        val restaurantId = restaurant?.id ?: return
        val userId = authRepository.currentUserId
        if (userId == null) {
            _favoriteError.value = "Sign in to save restaurants."
            return
        }

        viewModelScope.launch {
            val currentIds = if (_isFavorited.value) setOf(restaurantId) else emptySet()
            favoritesRepository.toggleRestaurantFavorite(
                userId = userId,
                restaurantId = restaurantId,
                currentIds = currentIds,
                tier = billingService.currentTier.value,
            )
                .onSuccess { _isFavorited.value = it }
                .onFailure { _favoriteError.value = it.userMessage("Couldn't update your saved restaurants. Try again.") }
        }
    }

    fun clearFavoriteError() {
        _favoriteError.value = null
    }

    /**
     * Formatted distance from user's location to this restaurant.
     * Returns null if location unavailable or restaurant has no coordinates.
     */
    fun formattedDistance(): String? {
        val coord = restaurant?.coordinate ?: return null
        return locationService.formattedDistance(coord.latitude, coord.longitude)
    }

    // MARK: - Intents

    fun createCallIntent(): Intent? {
        val uri = restaurant?.callUri ?: return null
        return Intent(Intent.ACTION_DIAL, uri)
    }

    fun createWebsiteIntent(): Intent? {
        val uri = restaurant?.websiteUri ?: return null
        return Intent(Intent.ACTION_VIEW, uri)
    }

    fun createDirectionsIntent(): Intent? {
        val coord = restaurant?.coordinate ?: return null
        val name = restaurant?.name?.let {
            Uri.encode(it)
        } ?: ""
        val uri = Uri.parse("google.navigation:q=${coord.latitude},${coord.longitude}&q=$name")
        return Intent(Intent.ACTION_VIEW, uri).apply {
            setPackage("com.google.android.apps.maps")
        }
    }

    fun createDirectionsFallbackIntent(): Intent? {
        val coord = restaurant?.coordinate ?: return null
        val uri = Uri.parse("geo:${coord.latitude},${coord.longitude}?q=${coord.latitude},${coord.longitude}")
        return Intent(Intent.ACTION_VIEW, uri)
    }

    // MARK: - Share

    /** Ends with the restaurant's page, by slug or id as iOS shareURL (AND-AUDIT-034). */
    val shareText: String
        get() {
            val r = restaurant ?: return ""
            val parts = mutableListOf(r.name)
            r.cuisine?.let { parts.add("($it)") }
            parts.add("- ${r.displayLocation}")
            r.rating?.let { parts.add("\u2B50 ${String.format(Locale.US, "%.1f", it)}") }
            return parts.joinToString(" ") + "\n\n" + PlaceShareLinks.footer(PlaceShareLinks.restaurantUrl(r.slug, r.id))
        }
}

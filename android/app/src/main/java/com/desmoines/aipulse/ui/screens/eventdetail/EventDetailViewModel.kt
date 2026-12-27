package com.desmoines.aipulse.ui.screens.eventdetail

import android.content.Intent
import android.net.Uri
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.desmoines.aipulse.data.model.Event
import com.desmoines.aipulse.data.remote.BillingService
import com.desmoines.aipulse.data.remote.EntityNotFoundException
import com.desmoines.aipulse.data.repository.AuthRepository
import com.desmoines.aipulse.data.repository.EventsRepository
import com.desmoines.aipulse.data.repository.FavoritesRepository
import com.desmoines.aipulse.data.repository.RestaurantsRepository
import com.desmoines.aipulse.util.DinnerBeforeShow
import com.desmoines.aipulse.util.DinnerPlan
import com.desmoines.aipulse.util.EventCalendarIntent
import com.desmoines.aipulse.util.EventReminderTiming
import com.desmoines.aipulse.util.EventShareText
import com.desmoines.aipulse.util.FetchGeneration
import com.desmoines.aipulse.util.LocalNotificationService
import com.desmoines.aipulse.util.LocationService
import com.desmoines.aipulse.util.NetworkMonitor
import com.desmoines.aipulse.util.RECONNECT_DEBOUNCE_MS
import com.desmoines.aipulse.util.ReminderSync
import com.desmoines.aipulse.util.onReconnect
import com.desmoines.aipulse.util.userMessage
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import java.time.Instant
import javax.inject.Inject

/**
 * ViewModel for the Event Detail screen.
 * Mirrors iOS EventDetailViewModel.swift.
 */
@HiltViewModel
class EventDetailViewModel @Inject constructor(
    private val eventsRepository: EventsRepository,
    private val locationService: LocationService,
    private val favoritesRepository: FavoritesRepository,
    private val authRepository: AuthRepository,
    private val billingService: BillingService,
    private val localNotificationService: LocalNotificationService,
    private val networkMonitor: NetworkMonitor,
    private val reminderSync: ReminderSync,
    private val restaurantsRepository: RestaurantsRepository,
) : ViewModel() {

    /** Wall clock, swappable so tests can pin "now" relative to an event. */
    internal var nowMillis: () -> Long = { System.currentTimeMillis() }

    private val _state = MutableStateFlow<EventDetailState>(EventDetailState.Loading)
    val state: StateFlow<EventDetailState> = _state.asStateFlow()

    private val loadedEvent: Event? get() = (_state.value as? EventDetailState.Loaded)?.event

    val isConnected: StateFlow<Boolean> get() = networkMonitor.isConnected

    private val _relatedEvents = MutableStateFlow<List<Event>>(emptyList())
    val relatedEvents: StateFlow<List<Event>> = _relatedEvents.asStateFlow()

    private val _otherDates = MutableStateFlow<List<Event>>(emptyList())
    /** The same event on other days, which the feed shows as one card. */
    val otherDates: StateFlow<List<Event>> = _otherDates.asStateFlow()

    private val _dinner = MutableStateFlow<DinnerPlan?>(null)
    /** Restaurants open before an evening show; null when there is nothing to suggest. */
    val dinner: StateFlow<DinnerPlan?> = _dinner.asStateFlow()

    private val _calendarAdded = MutableStateFlow(false)
    val calendarAdded: StateFlow<Boolean> = _calendarAdded.asStateFlow()

    private val _calendarError = MutableStateFlow<String?>(null)
    val calendarError: StateFlow<String?> = _calendarError.asStateFlow()

    // MARK: - Load Event

    private var requestedId: String? = null

    // A slow first request must not replace a newer one's answer.
    private val eventFetch = FetchGeneration()

    init {
        viewModelScope.launch {
            networkMonitor.isConnected.onReconnect().collect {
                delay(RECONNECT_DEBOUNCE_MS)
                if (_state.value == EventDetailState.Failed && networkMonitor.isConnected.value) retry()
            }
        }
    }

    fun loadEvent(id: String) {
        requestedId = id
        val token = eventFetch.bump()
        // An event already on screen stays there while it is read again.
        if (loadedEvent == null) _state.value = EventDetailState.Loading

        viewModelScope.launch {
            val result = eventsRepository.fetchEvent(id)
            if (!eventFetch.isCurrent(token)) return@launch
            result
                .onSuccess { event ->
                    _state.value = EventDetailState.Loaded(event)
                    refreshFavoriteState(event.id)
                    refreshReminderState(event)
                    launch { checkReminder(event.id, token) }
                    launch { loadOtherDates(event, token) }
                    launch { loadDinner(event, token) }
                    loadRelatedEvents(event.id, event.category)
                }
                .onFailure { error ->
                    if (error is EntityNotFoundException) {
                        _state.value = EventDetailState.NotFound
                        // Confirmed gone. A failed request never gets here.
                        localNotificationService.cancelReminder(id)
                    } else if (loadedEvent == null) {
                        _state.value = EventDetailState.Failed
                    }
                }
        }
    }

    fun retry() {
        requestedId?.let { loadEvent(it) }
    }

    /** The event's page on the site, which can open a link the app can't. */
    fun webUrl(): String? = requestedId?.let { EventShareText.url(it) }

    /** A failure leaves the section out; the rest of the screen doesn't need it. */
    private suspend fun loadOtherDates(event: Event, token: Int) {
        val dates = eventsRepository.fetchOtherDates(event).getOrDefault(emptyList())
        if (eventFetch.isCurrent(token)) _otherDates.value = dates
    }

    /** Asks for restaurants only when the event has a dinner time still to come. */
    private suspend fun loadDinner(event: Event, token: Int) {
        val now = Instant.ofEpochMilli(nowMillis())
        val plan = DinnerBeforeShow.slot(event, now)?.let { slot ->
            restaurantsRepository.fetchDinnerCandidates(slot.venue.latitude, slot.venue.longitude)
                .getOrNull()
                ?.let { DinnerPlan(slot, DinnerBeforeShow.pick(slot, it, now)) }
        }
        if (eventFetch.isCurrent(token)) _dinner.value = plan
    }

    private suspend fun loadRelatedEvents(eventId: String, category: String?) {
        if (category == null) return
        eventsRepository.fetchRelatedEvents(eventId, category)
            .onSuccess { _relatedEvents.value = it }
            .onFailure { _relatedEvents.value = emptyList() }
    }

    // MARK: - Favorites

    private val _isFavorited = MutableStateFlow(false)
    val isFavorited: StateFlow<Boolean> = _isFavorited.asStateFlow()

    private val _favoriteError = MutableStateFlow<String?>(null)
    val favoriteError: StateFlow<String?> = _favoriteError.asStateFlow()

    /**
     * Reads the persisted favorite state for [eventId].
     *
     * Until this was wired the heart was a local boolean that flipped on tap and
     * reset the moment the screen was reopened, so every save from a detail
     * screen was silently discarded.
     */
    private fun refreshFavoriteState(eventId: String) {
        val userId = authRepository.currentUserId
        if (userId == null) {
            _isFavorited.value = false
            return
        }
        viewModelScope.launch {
            favoritesRepository.loadFavorites(userId).onSuccess { state ->
                _isFavorited.value = eventId in state.favoriteEventIds
            }
        }
    }

    fun toggleFavorite() {
        val eventId = loadedEvent?.id ?: return
        val userId = authRepository.currentUserId
        if (userId == null) {
            _favoriteError.value = "Sign in to save events."
            return
        }

        viewModelScope.launch {
            val currentIds = if (_isFavorited.value) setOf(eventId) else emptySet()
            favoritesRepository.toggleEventFavorite(
                userId = userId,
                eventId = eventId,
                currentIds = currentIds,
                tier = billingService.currentTier.value,
            )
                .onSuccess { _isFavorited.value = it }
                .onFailure { _favoriteError.value = it.userMessage("Couldn't update your saved events. Try again.") }
        }
    }

    fun clearFavoriteError() {
        _favoriteError.value = null
    }

    // MARK: - Reminder

    private val _isReminderSet = MutableStateFlow(false)
    val isReminderSet: StateFlow<Boolean> = _isReminderSet.asStateFlow()

    private val _showReminderButton = MutableStateFlow(false)
    val showReminderButton: StateFlow<Boolean> = _showReminderButton.asStateFlow()

    private val _reminderMessage = MutableStateFlow<String?>(null)
    val reminderMessage: StateFlow<String?> = _reminderMessage.asStateFlow()

    /**
     * Reads the persisted reminder for [event] from [LocalNotificationService].
     *
     * The button used to hardcode "not set", so a reminder scheduled on an
     * earlier visit showed as "Remind Me" and there was no way to cancel it.
     */
    private fun refreshReminderState(event: Event) {
        val isSet = localNotificationService.isReminderSet(event.id)
        _isReminderSet.value = isSet
        _showReminderButton.value = isReminderButtonVisible(event, isSet, nowMillis())
    }

    /**
     * Asks the server about the event behind a set reminder: the row on screen
     * may be a cached one from before it moved.
     */
    private suspend fun checkReminder(eventId: String, token: Int) {
        val change = reminderSync.check(only = eventId).firstOrNull()
        if (!eventFetch.isCurrent(token)) return
        loadedEvent?.let { refreshReminderState(it) }
        if (change == null) return
        _reminderMessage.value = change.message
        // The check stored the row it read, so this shows what the message says.
        loadEvent(eventId)
    }

    /**
     * Sets or cancels the reminder for the loaded event.
     *
     * The caller is responsible for POST_NOTIFICATIONS on API 33+: it asks before
     * calling this, and calls [onNotificationPermissionDenied] instead when the
     * user says no, so nothing is scheduled that could never be shown.
     */
    fun toggleReminder() {
        val event = loadedEvent ?: return
        val startMillis = event.parsedDate?.toInstant()?.toEpochMilli() ?: return
        // A time-TBA row fires at 9am on its day, not an hour before a
        // placeholder time (AND-AUDIT-029).
        val fireAtMillis = EventReminderTiming.fireAtMillis(event) ?: return

        val nowSet = localNotificationService.toggleReminder(
            eventId = event.id,
            title = event.title,
            venue = event.venue,
            eventTimeMillis = startMillis,
            triggerAtMillis = fireAtMillis,
            isDayOf = !event.hasSpecificTime,
        )
        val wasSet = _isReminderSet.value
        _isReminderSet.value = nowSet
        _showReminderButton.value = isReminderButtonVisible(event, nowSet, nowMillis())

        // Asked to set one and it did not take: say why instead of leaving the
        // button looking like it ignored the tap.
        if (!wasSet && !nowSet) {
            _reminderMessage.value = EventReminderTiming.refusedMessage(event, nowMillis())
        }
    }

    /** The user declined POST_NOTIFICATIONS; nothing is scheduled. */
    fun onNotificationPermissionDenied() {
        _reminderMessage.value = EventReminderTiming.PERMISSION_DENIED_MESSAGE
    }

    fun clearReminderMessage() {
        _reminderMessage.value = null
    }

    companion object {
        /**
         * Whether the Remind Me button belongs on screen, matching iOS
         * EventDetailActions.swift: hidden once the event has started, since
         * there is nothing left to remind about, but kept while a reminder is
         * set so it can still be cancelled.
         *
         * A row with no real start time has no start to compare against, so
         * it shows until its 9am day-of reminder time has passed
         * (AND-AUDIT-029). Comparing the placeholder start kept the button on
         * screen into the evening of a SeatGeek row's day for a reminder that
         * could no longer be set.
         *
         * The rule lives in [EventReminderTiming.offersReminder] so Saved rows
         * use the same one (AND-AUDIT-033). Detail has no past/upcoming split,
         * so it passes isPast = false and the start-time checks decide.
         */
        internal fun isReminderButtonVisible(event: Event, isReminderSet: Boolean, nowMillis: Long): Boolean =
            EventReminderTiming.offersReminder(event, isPast = false, isSet = isReminderSet, nowMillis = nowMillis)
    }

    /**
     * Formatted distance from user's location to this event.
     * Returns null if location unavailable or event has no coordinates.
     */
    fun formattedDistance(): String? {
        val coord = loadedEvent?.coordinate ?: return null
        return locationService.formattedDistance(coord.latitude, coord.longitude)
    }

    // MARK: - Calendar Integration

    /**
     * Creates a calendar insert intent for the event. The start, end, all-day
     * flag and time zone come from EventCalendarEntry, the same rules iOS
     * uses (AND-AUDIT-027); the intent is shared with the Saved tab through
     * [EventCalendarIntent] (AND-AUDIT-028).
     */
    fun createCalendarIntent(): Intent? = loadedEvent?.let { EventCalendarIntent.build(it) }

    fun setCalendarAdded() {
        _calendarAdded.value = true
    }

    fun resetCalendarState() {
        _calendarAdded.value = false
        _calendarError.value = null
    }

    // MARK: - Share

    /** Built by [EventShareText], which the Saved tab shares too (AND-AUDIT-033). */
    val shareText: String
        get() = loadedEvent?.let { EventShareText.text(it) } ?: ""

    // MARK: - Directions

    /** Null when the row has no pin; the screen then searches by name instead. */
    fun createDirectionsIntent(): Intent? {
        val coord = loadedEvent?.coordinate ?: return null
        val uri = Uri.parse("google.navigation:q=${coord.latitude},${coord.longitude}")
        return Intent(Intent.ACTION_VIEW, uri).apply {
            setPackage("com.google.android.apps.maps")
        }
    }
}

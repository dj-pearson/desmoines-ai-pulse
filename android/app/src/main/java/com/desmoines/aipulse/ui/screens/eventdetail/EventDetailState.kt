package com.desmoines.aipulse.ui.screens.eventdetail

import com.desmoines.aipulse.data.model.Event

/** The one thing event detail is showing. */
sealed interface EventDetailState {
    data object Loading : EventDetailState
    data class Loaded(val event: Event) : EventDetailState

    /** The server answered and has no event to show under this link. */
    data object NotFound : EventDetailState

    /** No answer: offline, a timeout or a server error. Says nothing about the event. */
    data object Failed : EventDetailState
}

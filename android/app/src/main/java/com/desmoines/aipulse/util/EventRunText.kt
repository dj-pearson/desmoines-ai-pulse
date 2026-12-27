package com.desmoines.aipulse.util

import com.desmoines.aipulse.data.model.Event
import java.time.Instant
import java.time.LocalDate
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter

/**
 * How long an event runs, in Des Moines time. Ports eventRunLabel and
 * isRunningFromEarlierDay in src/lib/eventTiming.ts, as iOS EventTiming.swift
 * does. The lists keep a festival until it ends, so without this its card on
 * day two carries only a start date that has gone by.
 */
object EventRunText {

    /** Started on an earlier Des Moines day and still on. False for a called-off event. */
    fun isRunningFromEarlierDay(event: Event, now: Instant = Instant.now()): Boolean {
        val start = EventTimeText.desMoinesDay(event) ?: return false
        if (statedEnd(event) == null || event.status.isCalledOff || EventPastState.isPast(event, now)) return false
        return start.isBefore(now.atZone(EventSlug.CENTRAL).toLocalDate())
    }

    /** "Through Sun, Aug 23" for a run already under way, in place of a card's start date. Null for the rest. */
    fun cardLabel(event: Event, now: Instant = Instant.now()): String? {
        if (!isRunningFromEarlierDay(event, now)) return null
        return "Through ${endDay(event)?.format(formatter("EEE, MMM d")) ?: return null}"
    }

    /**
     * "Runs through Sun, Aug 23" once a multi-day run is under way,
     * "Aug 13 - Aug 23" before it starts, "7:00 - 10:00 PM CT" for a timed
     * single day. Null with no end, an end before the start, or once over.
     */
    fun detailLabel(event: Event, now: Instant = Instant.now()): String? {
        val start = EventTimeText.desMoinesStart(event) ?: return null
        val startDay = EventTimeText.desMoinesDay(event) ?: return null
        val end = statedEnd(event) ?: return null
        val lastDay = endDay(event) ?: return null
        if (EventPastState.isPast(event, now)) return null

        if (lastDay.isAfter(startDay)) {
            if (startDay.isBefore(now.atZone(EventSlug.CENTRAL).toLocalDate())) {
                return "Runs through ${lastDay.format(formatter("EEE, MMM d"))}"
            }
            return "${startDay.format(formatter("MMM d"))} - ${lastDay.format(formatter("MMM d"))}"
        }
        // One day: a time range, only when both ends are real times.
        if (!event.hasSpecificTime || !end.isAfter(start)) return null
        val sameHalf = (start.hour < 12) == (end.hour < 12)
        return "${start.format(formatter(if (sameHalf) "h:mm" else "h:mm a"))} - ${end.format(formatter("h:mm a"))} CT"
    }

    /** end_date on the Des Moines clock, when it is not before the start. */
    private fun statedEnd(event: Event): ZonedDateTime? {
        val start = EventTimeText.desMoinesStart(event) ?: return null
        val end = event.parsedEndDate?.atZoneSameInstant(EventSlug.CENTRAL) ?: return null
        return end.takeIf { !it.isBefore(start) }
    }

    private fun endDay(event: Event): LocalDate? = event.endDate?.let { EventSlug.centralDate(it) }

    private fun formatter(pattern: String): DateTimeFormatter = DateTimeFormatter.ofPattern(pattern, UiFormatLocale)
}

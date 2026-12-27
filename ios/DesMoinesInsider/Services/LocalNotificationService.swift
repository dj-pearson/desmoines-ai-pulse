import Foundation
import os
import UserNotifications

/// Manages local notifications for event reminders.
@MainActor
@Observable
final class LocalNotificationService {
    static let shared = LocalNotificationService()

    private(set) var scheduledEventIds: Set<String> = []

    /// The Settings master switch for event reminders (IOS-AUDIT-BUG-012).
    ///
    /// It used to be written and read in exactly ONE place - the Toggle in
    /// SettingsView - and nowhere else in the app consulted it. Turning "Event
    /// Reminders" off changed nothing: already-scheduled reminders still fired,
    /// and an event page would happily schedule new ones. A settings switch
    /// wired to nothing is worse than a missing setting, because it tells the
    /// user something untrue.
    ///
    /// Living on the service rather than in the view is what makes it
    /// load-bearing: scheduleReminder consults it, and turning it off clears
    /// what is already pending.
    var remindersEnabled: Bool {
        didSet {
            guard remindersEnabled != oldValue else { return }
            UserDefaults.standard.set(remindersEnabled, forKey: Self.remindersEnabledKey)
            if !remindersEnabled {
                cancelAllReminders()
            }
        }
    }

    /// Unchanged from the key the Toggle already wrote, so a user who had
    /// switched reminders off keeps that preference across this change.
    private static let remindersEnabledKey = "eventRemindersEnabled"

    private init() {
        // Defaults to ON for anyone who has never touched the switch, which is
        // the behaviour they have had until now: UserDefaults.bool returns false
        // for a missing key, and defaulting to false would silently disable
        // reminders for every existing user on upgrade.
        remindersEnabled = UserDefaults.standard.object(forKey: Self.remindersEnabledKey) as? Bool ?? true
        Task { await refreshScheduledEvents() }
    }

    // MARK: - Schedule Reminder

    /// What happened when a reminder was asked for (IOS-DD-EVENTS-14). Every
    /// early return used to be silent, so a denied permission, a switched-off
    /// setting or an event under an hour away all looked like success.
    enum ReminderResult: Equatable {
        case scheduled(Date)
        case tooSoon
        case alreadyStarted
        case denied
        case disabled
        case noDate
        case failed
    }

    /// When to fire, or nil when it is too late. Pure, so the timing is tested
    /// without the notification center.
    ///
    /// A timed event: an hour before, or fifteen minutes before when the hour
    /// has passed. A time-TBA event: 9:00 Des Moines time on its day, since
    /// "an hour before" a time nobody published means nothing.
    nonisolated static func reminderFireDate(eventStart: Date, hasSpecificTime: Bool, now: Date) -> Date? {
        if hasSpecificTime {
            let hourBefore = eventStart.addingTimeInterval(-3600)
            if hourBefore > now { return hourBefore }
            let quarterBefore = eventStart.addingTimeInterval(-15 * 60)
            if quarterBefore > now { return quarterBefore }
            return nil
        }
        let calendar = DesMoinesTime.calendar
        let morning = calendar.date(bySettingHour: 9, minute: 0, second: 0, of: eventStart)
        guard let morning, morning > now else { return nil }
        return morning
    }

    /// Schedules a local notification ahead of the event.
    @discardableResult
    func scheduleReminder(for event: Event) async -> ReminderResult {
        // The master switch, honoured here so every call site gets it.
        guard remindersEnabled else { return .disabled }
        guard let eventDate = event.parsedDate else { return .noDate }

        let now = Date()
        guard let triggerDate = Self.reminderFireDate(
            eventStart: eventDate, hasSpecificTime: event.hasSpecificTime, now: now
        ) else {
            return eventDate <= now ? .alreadyStarted : .tooSoon
        }

        let center = UNUserNotificationCenter.current()

        // Request permission if needed
        let settings = await center.notificationSettings()
        if settings.authorizationStatus == .notDetermined {
            let granted = try? await center.requestAuthorization(options: [.alert, .badge, .sound])
            guard granted == true else { return .denied }
        } else if settings.authorizationStatus == .denied {
            return .denied
        }

        do {
            try await center.add(Self.request(for: event, eventDate: eventDate, triggerDate: triggerDate, now: now))
            scheduledEventIds.insert(event.id)
            return .scheduled(triggerDate)
        } catch {
            AppLogger.general.error("Failed to schedule notification: \(error.localizedDescription)")
            return .failed
        }
    }

    private nonisolated static let identifierPrefix = "event-reminder-"

    private nonisolated static func identifier(_ eventId: String) -> String { identifierPrefix + eventId }

    /// The notification itself. One identifier per event, so adding it again
    /// replaces the pending one instead of making a second.
    private nonisolated static func request(
        for event: Event, eventDate: Date, triggerDate: Date, now: Date
    ) -> UNNotificationRequest {
        let content = UNMutableNotificationContent()
        content.title = "Event Reminder"
        if !event.hasSpecificTime {
            content.body = "\(event.title) is today"
        } else if eventDate.timeIntervalSince(triggerDate) < 3600 {
            content.body = "\(event.title) starts in 15 minutes"
        } else {
            content.body = "\(event.title) starts in 1 hour"
        }
        if let venue = event.venue {
            content.body += " at \(venue)"
        }
        content.sound = .default
        content.userInfo = StoredReminder(event: event).userInfo

        // Absolute, so the reminder fires at the right instant wherever the
        // phone is. Calendar.current components would be read back in the
        // zone the phone is in when it fires.
        let interval = triggerDate.timeIntervalSince(now)
        let trigger = UNTimeIntervalNotificationTrigger(timeInterval: max(interval, 1), repeats: false)

        return UNNotificationRequest(identifier: identifier(event.id), content: content, trigger: trigger)
    }

    // MARK: - Cancel Reminder

    func cancelReminder(for eventId: String) {
        let center = UNUserNotificationCenter.current()
        center.removePendingNotificationRequests(withIdentifiers: [Self.identifier(eventId)])
        scheduledEventIds.remove(eventId)
    }

    /// Clears every pending event reminder. Used when the master switch goes off.
    func cancelAllReminders() {
        let center = UNUserNotificationCenter.current()
        let identifiers = scheduledEventIds.map { Self.identifier($0) }
        center.removePendingNotificationRequests(withIdentifiers: identifiers)
        scheduledEventIds.removeAll()
    }

    // MARK: - Toggle

    /// Nil when an existing reminder was cancelled; otherwise what scheduling
    /// did, for the caller to report.
    @discardableResult
    func toggleReminder(for event: Event) async -> ReminderResult? {
        if isReminderSet(for: event.id) {
            cancelReminder(for: event.id)
            return nil
        } else {
            return await scheduleReminder(for: event)
        }
    }

    // MARK: - Check

    func isReminderSet(for eventId: String) -> Bool {
        scheduledEventIds.contains(eventId)
    }

    // MARK: - Refresh

    /// Syncs scheduledEventIds with what's actually pending in the notification center.
    func refreshScheduledEvents() async {
        scheduledEventIds = Set(await pendingReminders().map(\.eventId))
    }

    private func pendingReminders() async -> [StoredReminder] {
        let pending = await UNUserNotificationCenter.current().pendingNotificationRequests()
        return pending
            .filter { $0.identifier.hasPrefix(Self.identifierPrefix) }
            .compactMap { StoredReminder(userInfo: $0.content.userInfo) }
    }

    // MARK: - Keep reminders right

    /// How often a return to the app may re-read the reminders' events.
    private static let checkInterval: TimeInterval = 15 * 60
    private var lastCheckAt: Date?

    /// Brings pending reminders in line with rows just read from the server.
    /// Only pass rows a request returned: a cached one could move a reminder
    /// back to the old time. Reminders for other events are left alone.
    func reconcileReminders(with events: [Event], now: Date = Date()) async -> [ReminderChange] {
        let states = events.map { ($0.id, ReminderEventState.found($0)) }
        return await reconcile(states: Dictionary(states, uniquingKeysWith: { first, _ in first }), now: now)
    }

    /// Re-reads the events behind pending reminders and brings them in line.
    /// `eventId` limits it to one; without it this runs at most every fifteen
    /// minutes. A failed read changes nothing.
    func checkReminders(eventId: String? = nil, now: Date = Date()) async -> [ReminderChange] {
        guard NetworkMonitor.shared.isConnected else { return [] }
        if eventId == nil, let lastCheckAt, now.timeIntervalSince(lastCheckAt) < Self.checkInterval { return [] }
        let ids = await pendingReminders().map(\.eventId).filter { eventId == nil || $0 == eventId }
        guard !ids.isEmpty else { return [] }
        if eventId == nil { lastCheckAt = now }
        guard let states = try? await EventsService.shared.fetchReminderStates(ids: ids) else { return [] }
        return await reconcile(states: states, now: now)
    }

    private func reconcile(states: [String: ReminderEventState], now: Date) async -> [ReminderChange] {
        var changes: [ReminderChange] = []
        for stored in await pendingReminders() {
            let state = states[stored.eventId] ?? .unknown
            guard let text = await apply(EventReminder.action(stored: stored, current: state, now: now),
                                         stored: stored, state: state, now: now) else { continue }
            var title = stored.title ?? "An event you saved"
            if case .found(let event) = state { title = event.title }
            changes.append(ReminderChange(eventId: stored.eventId, title: title, text: text))
        }
        return changes
    }

    /// Carries out one action and says what to tell the user, or nil.
    private func apply(
        _ action: ReminderAction, stored: StoredReminder, state: ReminderEventState, now: Date
    ) async -> String? {
        switch action {
        case .keep:
            return nil
        case .cancel(let reason):
            cancelReminder(for: stored.eventId)
            return EventReminder.cancelled(reason)
        case .reschedule:
            guard case .found(let event) = state, let start = event.parsedDate else { return nil }
            guard let fireDate = Self.reminderFireDate(
                eventStart: start, hasSpecificTime: event.hasSpecificTime, now: now
            ) else {
                cancelReminder(for: stored.eventId)
                return EventReminder.tooLate(event)
            }
            do {
                // Straight to the center: permission was settled when the
                // reminder was first set, and asking again from a background
                // check would come out of nowhere.
                try await UNUserNotificationCenter.current().add(
                    Self.request(for: event, eventDate: start, triggerDate: fireDate, now: now)
                )
                // Merged into another listing: the reminder moves to it.
                if event.id != stored.eventId { cancelReminder(for: stored.eventId) }
                scheduledEventIds.insert(event.id)
                return EventReminder.rescheduled(stored: stored, to: event)
            } catch {
                // The old one is still pending, and still differs, so the next
                // check tries again.
                AppLogger.general.error("Failed to move a reminder: \(error.localizedDescription)")
                return nil
            }
        }
    }
}

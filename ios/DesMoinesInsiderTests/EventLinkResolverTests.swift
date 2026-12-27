import XCTest
@testable import DesMoinesInsider

/// The database as the resolver sees it. Each read applies the filters the
/// real one sends, so a row is found only by the read that would find it.
private final class MemoryLinks: EventLinkSource, @unchecked Sendable {
    struct Row {
        var id: String
        var title: String
        var date: String
        var previousDays: [String] = []
        var isMerged = false
        var mergedInto: String?
        var isHidden = false
        var archivedAt: String?

        var listing: EventListing {
            EventListing(id: id, isMerged: isMerged, mergedInto: mergedInto, isHidden: isHidden, archivedAt: archivedAt)
        }
        var isListed: Bool { !isMerged && !isHidden && archivedAt == nil }
        var candidate: EventLinkCandidate {
            EventLinkCandidate(
                candidate: .init(id: id, title: title, start: DateParser.parse(date)), listing: listing
            )
        }
        var event: Event { Event(id: id, title: title, date: date) }
    }

    struct Failure: Error { let code: String? }

    var rows: [Row]
    /// False until migration 20261224110010 is applied.
    var hasPreviousDays = true
    var movedError: Error?
    private(set) var movedReads = 0

    init(_ rows: [Row]) { self.rows = rows }

    private func inScope(_ row: Row, listed: Bool) -> Bool {
        !row.isHidden && row.isListed == listed
    }

    func linkCandidates(slug: String, listed: Bool) async throws -> [EventLinkCandidate] {
        guard let day = EventSlug.parseDate(slug), let window = EventSlug.dayWindow(day) else {
            return rows.filter { inScope($0, listed: listed) }.map(\.candidate)
        }
        return rows.filter { row in
            guard inScope(row, listed: listed), let start = DateParser.parse(row.date) else { return false }
            return start >= window.from && start < window.to
        }.map(\.candidate)
    }

    func movedCandidates(from day: String, listed: Bool) async throws -> [EventLinkCandidate]? {
        movedReads += 1
        if let movedError { throw movedError }
        guard hasPreviousDays else { return nil }
        return rows.filter { inScope($0, listed: listed) && $0.previousDays.contains(day) }.map(\.candidate)
    }

    func visibleEvent(id: String) async throws -> Event? {
        rows.first { $0.id == id && $0.isListed }?.event
    }

    func fetchArchivedEvent(id: String) async throws -> Event? {
        rows.first { $0.id == id && !$0.isHidden && !$0.isMerged && $0.archivedAt != nil }?.event
    }

    func fetchListing(id: String) async throws -> EventListing? {
        rows.first { $0.id == id }?.listing
    }
}

/// Links people share are slugs that carry the day. The cases of
/// src/hooks/__tests__/useEventBySlug.moved.test.ts, and the merged, archived
/// and hidden rows the app used to call "no longer available".
final class EventLinkResolverTests: XCTestCase {

    private let oldLink = "jazz-night-2026-10-01"
    /// Moved two weeks on: 7 PM Central, Thursday the 15th.
    private let moved = MemoryLinks.Row(
        id: "jazz", title: "Jazz Night", date: "2026-10-16T00:00:00Z", previousDays: ["2026-10-01"]
    )
    private let archivedAt = "2026-11-20T00:00:00Z"

    /// "jazz", "jazz (past)" or "nothing".
    private func opens(_ link: String, in source: MemoryLinks) async throws -> String {
        guard let found = try await EventLinkResolver(source: source).resolve(link) else { return "nothing" }
        return found.event.id + (found.isArchived ? " (past)" : "")
    }

    // MARK: - Moved

    func testAMovedEventIsFoundAtItsNewDate() async throws {
        let answer = try await opens(oldLink, in: MemoryLinks([moved]))
        XCTAssertEqual(answer, "jazz")
    }

    func testAnEventMovedTwiceAnswersToBothOldLinks() async throws {
        var twice = moved
        twice.previousDays = ["2026-10-01", "2026-10-08"]
        let first = try await opens(oldLink, in: MemoryLinks([twice]))
        let second = try await opens("jazz-night-2026-10-08", in: MemoryLinks([twice]))
        XCTAssertEqual([first, second], ["jazz", "jazz"])
    }

    func testAMovedEventBeatsAGuessAtAnotherOne() async throws {
        // The day's only event, sharing the word "night".
        let trivia = MemoryLinks.Row(id: "trivia", title: "Trivia Night", date: "2026-10-01T23:00:00Z")
        let answer = try await opens(oldLink, in: MemoryLinks([trivia, moved]))
        XCTAssertEqual(answer, "jazz")
    }

    func testTheRowOnThatDayUnderThatTitleWinsWithNoExtraRead() async throws {
        let replacement = MemoryLinks.Row(id: "replacement", title: "Jazz Night", date: "2026-10-01T23:00:00Z")
        let source = MemoryLinks([moved, replacement])
        let answer = try await opens(oldLink, in: source)
        XCTAssertEqual(answer, "replacement")
        XCTAssertEqual(source.movedReads, 0)
    }

    func testTwoEventsThatLeftForDifferentDaysAreNotGuessedBetween() async throws {
        var other = moved
        other.id = "jazz-2"
        other.date = "2026-10-23T00:00:00Z"
        let answer = try await opens(oldLink, in: MemoryLinks([moved, other]))
        XCTAssertEqual(answer, "nothing")
    }

    func testADifferentTitleThatLeftTheSameDayDoesNotMatch() async throws {
        let answer = try await opens("jazz-2026-10-01", in: MemoryLinks([moved]))
        XCTAssertEqual(answer, "nothing")
    }

    func testAMovedRowThatWasThenMergedOrArchived() async throws {
        var merged = moved
        merged.isMerged = true
        merged.mergedInto = "kept"
        let kept = MemoryLinks.Row(id: "kept", title: "Jazz Night at Noce", date: moved.date)
        let survivor = try await opens(oldLink, in: MemoryLinks([merged, kept]))
        XCTAssertEqual(survivor, "kept")

        var past = moved
        past.archivedAt = archivedAt
        let archived = try await opens(oldLink, in: MemoryLinks([past]))
        XCTAssertEqual(archived, "jazz (past)")
    }

    func testAMissingColumnIsAMissAndAFailedReadIsAnError() async throws {
        let source = MemoryLinks([moved])
        source.hasPreviousDays = false
        let answer = try await opens(oldLink, in: source)
        XCTAssertEqual(answer, "nothing")

        source.movedError = MemoryLinks.Failure(code: "57014")
        do {
            _ = try await EventLinkResolver(source: source).resolve(oldLink)
            XCTFail("a timeout is not 'no longer available'")
        } catch {
            XCTAssertFalse(FavoritesService.errorCode(error) == "PGRST116")
        }
    }

    func testADayThatIsNotOnTheCalendarIsNotSent() async throws {
        let source = MemoryLinks([moved])
        _ = try await opens("jazz-night-2026-02-31", in: source)
        XCTAssertEqual(source.movedReads, 0)
        XCTAssertNil(EventSlug.movedFromDay("jazz-night-2026-02-31"))
        XCTAssertEqual(EventSlug.movedFromDay(oldLink), "2026-10-01")
        XCTAssertNil(EventSlug.movedFromDay("jazz-night"))
    }

    // MARK: - Same day

    private func onTheDay(_ change: (inout MemoryLinks.Row) -> Void) -> MemoryLinks.Row {
        var row = MemoryLinks.Row(id: "jazz", title: "Jazz Night", date: "2026-10-01T23:00:00Z")
        change(&row)
        return row
    }

    func testLastMonthsConcertOpensAsAPastEvent() async throws {
        let answer = try await opens(oldLink, in: MemoryLinks([onTheDay { $0.archivedAt = self.archivedAt }]))
        XCTAssertEqual(answer, "jazz (past)")
    }

    func testAMergedEventOpensItsSurvivorOrNothing() async throws {
        let merged = onTheDay { $0.isMerged = true; $0.mergedInto = "kept" }
        let kept = MemoryLinks.Row(id: "kept", title: "An Evening of Jazz", date: "2026-10-01T23:00:00Z")
        // The survivor is that day's only listed event, sharing a word.
        let survivor = try await opens(oldLink, in: MemoryLinks([merged, kept]))
        XCTAssertEqual(survivor, "kept")
        let alone = try await opens(oldLink, in: MemoryLinks([onTheDay { $0.isMerged = true }]))
        XCTAssertEqual(alone, "nothing")
    }

    func testAHiddenEventStaysUnavailable() async throws {
        let hidden = onTheDay { $0.isHidden = true; $0.archivedAt = self.archivedAt }
        let answer = try await opens(oldLink, in: MemoryLinks([hidden]))
        XCTAssertEqual(answer, "nothing")
        let merged = onTheDay { $0.isMerged = true; $0.mergedInto = "off" }
        let survivor = MemoryLinks.Row(id: "off", title: "Other", date: "2026-12-01T23:00:00Z", isHidden: true)
        let viaMerge = try await opens(oldLink, in: MemoryLinks([merged, survivor]))
        XCTAssertEqual(viaMerge, "nothing")
    }

    func testARetitledEventStillOpensWhenNothingMoved() async throws {
        let retitled = MemoryLinks.Row(id: "show", title: "Friday Jazz Showcase", date: "2026-10-01T23:00:00Z")
        let answer = try await opens(oldLink, in: MemoryLinks([retitled]))
        XCTAssertEqual(answer, "show")
    }

    // MARK: - Ids

    func testAnIdFollowsMergesAndOpensPastEvents() async throws {
        let a = "550e8400-e29b-41d4-a716-446655440000"
        let b = "550e8400-e29b-41d4-a716-446655440001"
        let first = MemoryLinks.Row(id: a, title: "A", date: "2026-10-01T23:00:00Z", isMerged: true, mergedInto: b)
        let second = MemoryLinks.Row(id: b, title: "B", date: "2026-10-01T23:00:00Z", archivedAt: archivedAt)
        let answer = try await opens(a, in: MemoryLinks([first, second]))
        XCTAssertEqual(answer, b + " (past)")
    }
}

import XCTest
import Supabase
@testable import DesMoinesInsider

/// "Your Requests" in Settings. The words and filters are the ones
/// src/lib/supportThread.ts uses on the website.
@MainActor
final class SupportRequestsTests: XCTestCase {

    private final class FakeStore: SupportRequestsStoring {
        var rows: [SupportRequest] = []
        var fetchError: Error?
        var replyError: Error?
        var rateError: Error?
        var ratingResult = SupportRatingResult()
        var fetchedFor: [String] = []
        var replies: [String] = []
        var replyIds: [String] = []
        var ratings: [(score: Int, comment: String?)] = []
        var duringReply: () -> Void = {}
        var duringFetch: () async -> Void = {}

        func fetch(userId: String) async throws -> [SupportRequest] {
            fetchedFor.append(userId)
            let answer = rows
            await duringFetch()
            if let fetchError { throw fetchError }
            return answer
        }
        func reply(ticketId: String, messageId: String, body: String) async throws {
            replyIds.append(messageId)
            duringReply()
            if let replyError { throw replyError }
            replies.append(body)
        }
        func rate(ticketId: String, score: Int, comment: String?) async throws -> SupportRatingResult {
            if let rateError { throw rateError }
            ratings.append((score, comment))
            return ratingResult
        }
    }

    private let sentAt = "2026-01-05T15:00:00Z"
    private func answered(_ status: String, csat: Int? = nil) -> SupportRequest {
        SupportRequest(id: "t1", subject: "Contact: Billing", status: status, createdAt: sentAt, csatScore: csat, messages: [
            SupportMessage(id: "m1", sender: .user, body: "Help", createdAt: sentAt),
            SupportMessage(id: "m2", sender: .admin, body: "Done", createdAt: "2026-01-06T15:00:00Z"),
        ])
    }

    private func loaded(_ rows: [SupportRequest]) async -> (SupportRequestsViewModel, FakeStore) {
        let store = FakeStore()
        store.rows = rows
        let vm = SupportRequestsViewModel(store: store, now: { Date(timeIntervalSince1970: 1_768_000_000) })
        await vm.load(userId: "user-a")
        return (vm, store)
    }

    // MARK: - What the owner sees

    func testDecodingHidesWhatIsNotForTheOwnerAndSortsTheRest() throws {
        let json = """
        [{"id":"t1","subject":null,"body":"Where is my refund?","status":"escalated",
          "created_at":"2026-01-05T15:00:00.123456+00:00","csat_score":null,"messages":[
          {"id":"late","sender":"admin","body":"On its way","metadata":null,"created_at":"2026-01-07T15:00:00+00:00"},
          {"id":"note","sender":"admin","body":"angry customer","metadata":{"internal":true},"created_at":"2026-01-06T15:00:00+00:00"},
          {"id":"textnote","sender":"admin","body":"note","metadata":{"internal":"true"},"created_at":"2026-01-06T15:00:00+00:00"},
          {"id":"draft","sender":"agent","body":"unsent","metadata":{"draft":true,"score":0.4},"created_at":"2026-01-06T15:00:00+00:00"},
          {"id":"prompt","sender":"system","body":"Rate us","metadata":{},"created_at":"2026-01-06T15:00:00+00:00"},
          {"id":"future","sender":"robot","body":"?","metadata":null,"created_at":"2026-01-06T15:00:00+00:00"},
          {"id":"early","sender":"agent","body":"Looking","metadata":{"draft":false,"name":"x"},"created_at":"2026-01-05T16:00:00+00:00"}
        ]}]
        """
        let request = try XCTUnwrap(JSONDecoder().decode([SupportRequest].self, from: Data(json.utf8)).first)
        XCTAssertEqual(request.messages.map(\.id), ["early", "late"])
        XCTAssertEqual(request.lastReplyAt, "2026-01-07T15:00:00+00:00")
        // The question was only ever on the ticket.
        XCTAssertEqual(request.conversation.map(\.body), ["Where is my refund?", "Looking", "On its way"])
        XCTAssertEqual(request.conversation.map(\.senderName), ["You", "Support assistant", "Des Moines Insider"])
        XCTAssertEqual(request.title, "Support request")
    }

    func testTitlesAndStatuses() {
        func title(_ subject: String?) -> String { SupportRequest(id: "t", subject: subject, createdAt: sentAt).title }
        XCTAssertEqual(title("In-app chat: How do I cancel?"), "How do I cancel?")
        XCTAssertEqual(title("Contact: Billing"), "Billing")
        XCTAssertEqual(title("Contact: "), "Support request")
        XCTAssertEqual(title("My Contact: Bob"), "My Contact: Bob")

        XCTAssertEqual(answered("awaiting_user").statusText, "We replied")
        XCTAssertEqual(SupportRequest(id: "t", status: "awaiting_user", createdAt: sentAt).statusText, "We have it")
        XCTAssertEqual(answered("escalated").statusText, "With our team")
        XCTAssertEqual(answered("resolved").statusText, "Resolved")
        XCTAssertEqual(answered("closed").statusText, "Closed")
        XCTAssertEqual(answered("ai_handling").statusText, "We have it")
        XCTAssertTrue(answered("resolved").canBeRated)
        XCTAssertFalse(answered("resolved", csat: 4).canBeRated)
        XCTAssertFalse(answered("escalated").canBeRated)
    }

    // MARK: - Loading

    func testAFailedLoadIsNotAnEmptyList() async {
        let store = FakeStore()
        store.fetchError = URLError(.notConnectedToInternet)
        let vm = SupportRequestsViewModel(store: store)
        XCTAssertEqual(vm.state, .loading)
        await vm.load(userId: "user-a")
        XCTAssertEqual(vm.state, .failed)

        store.fetchError = nil
        await vm.load(userId: "user-a")
        XCTAssertEqual(vm.state, .loaded)
        XCTAssertTrue(vm.requests.isEmpty)
    }

    func testAFailedRefreshKeepsTheList() async {
        let (vm, store) = await loaded([answered("escalated")])
        store.fetchError = URLError(.timedOut)
        await vm.load(userId: "user-a")
        XCTAssertEqual(vm.state, .failed)
        XCTAssertEqual(vm.requests.count, 1)
    }

    func testAnotherAccountStartsEmptyAndALateAnswerIsDropped() async {
        let (vm, store) = await loaded([answered("escalated")])
        vm.setDraft("private", for: "t1")
        // The first account's refresh is still out when the second one signs in.
        store.duringFetch = {
            store.duringFetch = {}
            store.rows = []
            await vm.load(userId: "user-b")
        }
        await vm.load(userId: "user-a")
        XCTAssertTrue(vm.requests.isEmpty)
        XCTAssertTrue(vm.replies.isEmpty)
        XCTAssertEqual(store.fetchedFor.last, "user-b")
    }

    // MARK: - Replying

    func testASentReplyShowsInTheThreadEvenWhenTheRefreshFails() async {
        let (vm, store) = await loaded([answered("resolved")])
        vm.setDraft("  Still broken \n", for: "t1")
        store.fetchError = URLError(.timedOut)
        await vm.send("t1")
        XCTAssertEqual(store.replies, ["Still broken"])
        XCTAssertEqual(vm.request("t1")?.messages.last?.body, "Still broken")
        XCTAssertEqual(vm.replies["t1"]?.draft, "")
        XCTAssertEqual(vm.replies["t1"]?.didSend, true)
    }

    func testAFailedReplyKeepsTheText() async {
        let (vm, store) = await loaded([answered("escalated")])
        store.replyError = URLError(.notConnectedToInternet)
        vm.setDraft("Still broken", for: "t1")
        await vm.send("t1")
        XCTAssertEqual(vm.replies["t1"]?.draft, "Still broken")
        XCTAssertEqual(vm.replies["t1"]?.didFail, true)
        XCTAssertEqual(vm.replies["t1"]?.canSend, true)
        XCTAssertEqual(vm.request("t1")?.messages.count, 2)
    }

    func testRetryingTheSameTextReusesItsMessageIdAndNewTextDoesNot() async {
        let (vm, store) = await loaded([answered("escalated")])
        store.replyError = URLError(.networkConnectionLost)
        vm.setDraft("Still broken", for: "t1")
        await vm.send("t1")
        await vm.send("t1")
        XCTAssertEqual(store.replyIds.count, 2)
        XCTAssertEqual(store.replyIds[0], store.replyIds[1])
        vm.setDraft("Still broken today", for: "t1")
        await vm.send("t1")
        XCTAssertNotEqual(store.replyIds[1], store.replyIds[2])
    }

    func testTypingWhileAReplyIsSendingIsKept() async {
        let (vm, store) = await loaded([answered("escalated")])
        vm.setDraft("First", for: "t1")
        store.duringReply = {
            XCTAssertEqual(vm.replies["t1"]?.canSend, false, "one send at a time")
            vm.setDraft("First and more", for: "t1")
        }
        await vm.send("t1")
        XCTAssertEqual(store.replies, ["First"])
        XCTAssertEqual(vm.replies["t1"]?.draft, "First and more")
    }

    func testAReplyOverTheLimitIsHeldAndNotCut() async {
        let (vm, store) = await loaded([answered("escalated")])
        // One character to Swift, two code points to Postgres.
        let flag = "\u{1F1FA}\u{1F1F8}"
        vm.setDraft(String(repeating: flag, count: 2000), for: "t1")
        XCTAssertEqual(vm.replies["t1"]?.canSend, true)
        XCTAssertEqual(vm.replies["t1"]?.countText, "4000 of 4000 characters")

        let long = String(repeating: "a", count: 4001)
        vm.setDraft(long, for: "t1")
        XCTAssertEqual(vm.replies["t1"]?.isTooLong, true)
        await vm.send("t1")
        XCTAssertTrue(store.replies.isEmpty)
        XCTAssertEqual(vm.replies["t1"]?.draft, long)
        vm.setDraft("   ", for: "t1")
        XCTAssertEqual(vm.replies["t1"]?.canSend, false)
        XCTAssertNil(vm.replies["t1"]?.countText)
    }

    // MARK: - Rating

    func testALowRatingSaysAPersonWillLookAndRefreshes() async {
        let (vm, store) = await loaded([answered("resolved")])
        await vm.rate("t1")
        XCTAssertTrue(store.ratings.isEmpty, "no score yet")

        vm.ratings["t1", default: .init()].score = 2
        vm.ratings["t1"]?.comment = " Slow "
        store.ratingResult = SupportRatingResult(reEscalated: true)
        store.rows = [answered("escalated", csat: 2)]
        await vm.rate("t1")
        XCTAssertEqual(store.ratings.first?.score, 2)
        XCTAssertEqual(store.ratings.first?.comment, "Slow")
        XCTAssertEqual(vm.ratings["t1"]?.thanks, "Thanks. We have your rating and your comment.")
        XCTAssertEqual(vm.ratings["t1"]?.isReopened, true)
        XCTAssertEqual(vm.request("t1")?.status, "escalated")
    }

    func testAFailedRatingKeepsTheAnswerAndCanBeRetried() async {
        let (vm, store) = await loaded([answered("resolved")])
        vm.ratings["t1", default: .init()].score = 5
        store.rateError = FunctionsError.httpError(code: 429, data: Data())
        await vm.rate("t1")
        XCTAssertEqual(vm.ratings["t1"]?.failure, SupportRequestsViewModel.failureText(status: 429))
        XCTAssertEqual(vm.ratings["t1"]?.canSend, true)

        store.rateError = nil
        await vm.rate("t1")
        XCTAssertNil(vm.ratings["t1"]?.failure)
        XCTAssertEqual(vm.ratings["t1"]?.thanks, "Thanks. You rated this 5 out of 5.")
        XCTAssertNil(store.ratings.first?.comment)
    }

    func testWhatIsSaidAboutARequestRatedBefore() {
        func thanks(_ saved: Bool?, comment: Bool) -> String {
            SupportRequestsViewModel.thanks(
                SupportRatingResult(alreadyRated: true, commentSaved: saved), score: 5, hadComment: comment
            )
        }
        XCTAssertEqual(thanks(nil, comment: false), "You've already rated this request.")
        XCTAssertEqual(thanks(true, comment: true), "You'd already rated this request. We added your comment.")
        XCTAssertTrue(thanks(false, comment: true).contains("weren't added"))
    }
}

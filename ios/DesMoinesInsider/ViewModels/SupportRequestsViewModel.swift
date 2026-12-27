import Foundation
import Supabase

@MainActor
protocol SupportRequestsStoring {
    func fetch(userId: String) async throws -> [SupportRequest]
    /// Sending the same `messageId` again after a lost answer adds nothing.
    func reply(ticketId: String, messageId: String, body: String) async throws
    func rate(ticketId: String, score: Int, comment: String?) async throws -> SupportRatingResult
}

/// "Your Requests": the signed-in person's support tickets, the thread of each,
/// a reply and a rating.
@MainActor
@Observable
final class SupportRequestsViewModel {
    enum State: Equatable { case loading, loaded, failed }

    /// The reply box of one ticket. Kept here, so leaving a thread and coming
    /// back finds the text where it was.
    struct Reply: Equatable {
        var draft = ""
        fileprivate(set) var isSending = false
        fileprivate(set) var didFail = false
        fileprivate(set) var didSend = false
        /// Kept while the same text is retried, so a lost answer can't post it twice.
        fileprivate var messageId: String?

        fileprivate var body: String { draft.trimmingCharacters(in: .whitespacesAndNewlines) }
        /// Over the server's limit. The text is kept and Send waits, rather
        /// than cutting off the end of what someone pasted.
        var isTooLong: Bool { SupportRequest.length(of: body) > SupportRequest.maxReplyLength }
        var canSend: Bool { !body.isEmpty && !isTooLong && !isSending }
        /// Shown from 200 before the limit.
        var countText: String? {
            let count = SupportRequest.length(of: body)
            guard count > SupportRequest.maxReplyLength - 200 else { return nil }
            return "\(count) of \(SupportRequest.maxReplyLength) characters"
        }
    }

    /// The rating of one resolved ticket.
    struct Rating: Equatable {
        var score = 0
        var comment = ""
        fileprivate(set) var isSending = false
        fileprivate(set) var failure: String?
        fileprivate(set) var thanks: String?
        fileprivate(set) var isReopened = false

        fileprivate var text: String { comment.trimmingCharacters(in: .whitespacesAndNewlines) }
        var isTooLong: Bool { SupportRequest.length(of: text) > SupportRequest.maxCommentLength }
        var canSend: Bool { (1...5).contains(score) && !isTooLong && !isSending }
    }

    private(set) var state: State = .loading
    private(set) var requests: [SupportRequest] = []
    var replies: [String: Reply] = [:]
    var ratings: [String: Rating] = [:]

    private var userId: String?
    private let store: SupportRequestsStoring
    private let now: () -> Date

    init(
        store: SupportRequestsStoring = SupabaseSupportRequestsStore(),
        now: @escaping () -> Date = Date.init
    ) {
        self.store = store
        self.now = now
    }

    func request(_ id: String) -> SupportRequest? { requests.first { $0.id == id } }

    // MARK: - Load

    /// A failed refresh keeps what is on screen; `state` says it is not fresh.
    func load(userId: String?) async {
        if !UserID.same(self.userId, userId) {
            requests = []
            replies = [:]
            ratings = [:]
            self.userId = userId
        }
        guard let userId else {
            state = .loaded
            return
        }
        if requests.isEmpty { state = .loading }
        do {
            let rows = try await store.fetch(userId: userId)
            guard UserID.same(self.userId, userId) else { return }
            requests = rows
            state = .loaded
        } catch {
            // Leaving the screen cancels the request, which is not a failure.
            guard UserID.same(self.userId, userId), !Task.isCancelled else { return }
            AppLogger.network.warning("Support requests load failed: \(error.localizedDescription)")
            state = .failed
        }
    }

    // MARK: - Reply

    func setDraft(_ text: String, for id: String) {
        var reply = replies[id] ?? Reply()
        guard reply.draft != text else { return }
        reply.draft = text
        reply.didSend = false
        reply.messageId = nil
        replies[id] = reply
    }

    func send(_ id: String) async {
        guard let reply = replies[id], reply.canSend else { return }
        let sender = userId
        let body = reply.body
        let messageId = reply.messageId ?? UUID().uuidString
        replies[id]?.messageId = messageId
        replies[id]?.isSending = true
        replies[id]?.didFail = false
        do {
            try await store.reply(ticketId: id, messageId: messageId, body: body)
        } catch {
            guard UserID.same(userId, sender) else { return }
            AppLogger.network.warning("Support reply failed: \(error.localizedDescription)")
            replies[id]?.isSending = false
            replies[id]?.didFail = true
            return
        }
        guard UserID.same(userId, sender) else { return }
        replies[id]?.isSending = false
        replies[id]?.messageId = nil
        // What was typed while it was sending is the start of the next one.
        if replies[id]?.body == body {
            replies[id]?.draft = ""
            replies[id]?.didSend = true
        }
        if let index = requests.firstIndex(where: { $0.id == id }) {
            requests[index].append(SupportMessage(
                id: messageId, sender: .user, body: body, createdAt: DateParser.toISO(now())
            ))
        }
        // A reply can reopen the ticket, which the database decides.
        await load(userId: userId)
    }

    // MARK: - Rating

    func rate(_ id: String) async {
        guard let rating = ratings[id], rating.canSend else { return }
        let sender = userId
        ratings[id]?.isSending = true
        ratings[id]?.failure = nil
        do {
            let result = try await store.rate(
                ticketId: id,
                score: rating.score,
                comment: rating.text.isEmpty ? nil : rating.text
            )
            guard UserID.same(userId, sender) else { return }
            ratings[id]?.isSending = false
            ratings[id]?.thanks = Self.thanks(result, score: rating.score, hadComment: !rating.text.isEmpty)
            ratings[id]?.isReopened = result.reEscalated == true
        } catch {
            guard UserID.same(userId, sender) else { return }
            AppLogger.network.warning("Support rating failed: \(error.localizedDescription)")
            ratings[id]?.isSending = false
            ratings[id]?.failure = Self.failureText(status: Self.httpStatus(of: error))
            return
        }
        // A low rating reopens the ticket.
        await load(userId: userId)
    }

    /// On a ticket rated before now, only `commentSaved` says the comment took.
    static func thanks(_ result: SupportRatingResult, score: Int, hadComment: Bool) -> String {
        guard result.alreadyRated == true else {
            return hadComment
                ? "Thanks. We have your rating and your comment."
                : "Thanks. You rated this \(score) out of 5."
        }
        guard hadComment else { return "You've already rated this request." }
        return result.commentSaved == true
            ? "You'd already rated this request. We added your comment."
            : "This request already has a rating and a comment, so the new ones weren't added."
    }

    static func failureText(status: Int?) -> String {
        switch status {
        case 403: return "This request belongs to a different account."
        case 404: return "We couldn't find that support request."
        case 429: return "Too many tries. Wait a few minutes, then send it again."
        default: return "Your rating didn't send. It's still here, so you can try again."
        }
    }

    private static func httpStatus(of error: Error) -> Int? {
        guard case FunctionsError.httpError(let code, _) = error else { return nil }
        return code
    }
}

@MainActor
struct SupabaseSupportRequestsStore: SupportRequestsStoring {
    nonisolated init() {}

    private static let maxRequests = 50

    func fetch(userId: String) async throws -> [SupportRequest] {
        guard let supabase = SupabaseService.shared.client else { throw AuthService.AuthError.notConfigured }
        // user_id is filtered here as well as by the row policy: an admin's
        // session can read everybody's tickets. A merged ticket's messages
        // moved to the one it joined, so it would show as an empty duplicate.
        return try await supabase
            .from("support_tickets")
            .select("id, subject, body, status, created_at, csat_score, messages:support_messages(id, sender, body, metadata, created_at)")
            .eq("user_id", value: userId)
            .is("merged_into", value: nil)
            .order("created_at", ascending: false)
            .limit(Self.maxRequests)
            .execute()
            .value
    }

    func reply(ticketId: String, messageId: String, body: String) async throws {
        guard let supabase = SupabaseService.shared.client else { throw AuthService.AuthError.notConfigured }
        struct Row: Encodable {
            let id: String
            let ticket_id: String
            let sender = "user"
            let body: String
        }
        do {
            try await supabase
                .from("support_messages")
                .insert(Row(id: messageId, ticket_id: ticketId, body: body), returning: .minimal)
                .execute()
        } catch where FavoritesService.errorCode(error) == "23505" {
            // The first try got there and its answer didn't come back.
        }
    }

    func rate(ticketId: String, score: Int, comment: String?) async throws -> SupportRatingResult {
        guard let supabase = SupabaseService.shared.client else { throw AuthService.AuthError.notConfigured }
        struct Payload: Encodable {
            let ticketId: String
            let score: Int
            let comment: String?
        }
        return try await supabase.functions.invoke(
            "support-csat-submit",
            options: .init(method: .post, body: Payload(ticketId: ticketId, score: score, comment: comment))
        )
    }
}

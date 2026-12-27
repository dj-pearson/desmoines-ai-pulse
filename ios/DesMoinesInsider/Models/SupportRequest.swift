import Foundation

/// One message on a support ticket.
///
/// The row policy (support_messages_user_read) already hides what the owner
/// may not see. `isVisibleToOwner` repeats it, as src/lib/supportThread.ts
/// does, because an admin's session reads every row through another policy.
struct SupportMessage: Decodable, Identifiable, Equatable {
    enum Sender: String { case user, agent, admin, system }

    let id: String
    /// nil for a sender this build does not know, which is not shown.
    let sender: Sender?
    let body: String
    let createdAt: String
    let isVisibleToOwner: Bool

    init(id: String, sender: Sender, body: String, createdAt: String) {
        self.id = id
        self.sender = sender
        self.body = body
        self.createdAt = createdAt
        isVisibleToOwner = sender != .system
    }

    private enum CodingKeys: String, CodingKey {
        case id, sender, body, metadata
        case createdAt = "created_at"
    }

    /// The two metadata keys that matter, as a JSON true or the text "true":
    /// the policy compares text, so it hides both.
    private struct Flags: Decodable {
        var isPrivate = false

        private enum CodingKeys: String, CodingKey { case `internal`, draft }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            func isSet(_ key: CodingKeys) -> Bool {
                (try? c.decode(Bool.self, forKey: key)) == true || (try? c.decode(String.self, forKey: key)) == "true"
            }
            isPrivate = isSet(.internal) || isSet(.draft)
        }
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        sender = Sender(rawValue: try c.decode(String.self, forKey: .sender))
        body = try c.decode(String.self, forKey: .body)
        createdAt = try c.decode(String.self, forKey: .createdAt)
        // Null, or not an object: nothing in it can mark the row private.
        let flags = try? c.decode(Flags.self, forKey: .metadata)
        isVisibleToOwner = sender != nil && sender != .system && flags?.isPrivate != true
    }

    var senderName: String {
        switch sender {
        case .user: return "You"
        case .agent: return "Support assistant"
        case .admin, .system, nil: return "Des Moines Insider"
        }
    }
}

/// A support ticket and the part of its thread the owner may read. Same words
/// and rules as src/lib/supportThread.ts.
struct SupportRequest: Decodable, Identifiable, Equatable {
    static let maxReplyLength = 4000
    static let maxCommentLength = 1000

    let id: String
    let subject: String?
    let body: String
    let status: String
    let createdAt: String
    let csatScore: Int?
    /// Oldest first, already filtered.
    private(set) var messages: [SupportMessage]

    init(
        id: String, subject: String? = nil, body: String = "", status: String = "new",
        createdAt: String, csatScore: Int? = nil, messages: [SupportMessage] = []
    ) {
        self.id = id
        self.subject = subject
        self.body = body
        self.status = status
        self.createdAt = createdAt
        self.csatScore = csatScore
        self.messages = messages
    }

    private enum CodingKeys: String, CodingKey {
        case id, subject, body, status, messages
        case createdAt = "created_at"
        case csatScore = "csat_score"
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        subject = try c.decodeIfPresent(String.self, forKey: .subject)
        body = try c.decode(String.self, forKey: .body)
        status = try c.decode(String.self, forKey: .status)
        createdAt = try c.decode(String.self, forKey: .createdAt)
        csatScore = try c.decodeIfPresent(Int.self, forKey: .csatScore)
        messages = try (c.decodeIfPresent([SupportMessage].self, forKey: .messages) ?? [])
            .filter(\.isVisibleToOwner)
            .sorted { $0.createdAt < $1.createdAt }
    }

    /// "In-app chat: How do I..." is our label, not something they wrote.
    var title: String {
        var text = subject ?? ""
        for prefix in ["In-app chat: ", "Contact: "] where text.hasPrefix(prefix) {
            text.removeFirst(prefix.count)
            break
        }
        text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return text.isEmpty ? "Support request" : text
    }

    var statusText: String {
        switch status {
        case "resolved": return "Resolved"
        case "closed": return "Closed"
        case "awaiting_user" where messages.last.map({ $0.sender != .user }) == true: return "We replied"
        case "escalated": return "With our team"
        default: return "We have it"
        }
    }

    var isFinished: Bool { status == "resolved" || status == "closed" }
    var canBeRated: Bool { status == "resolved" && csatScore == nil }

    /// When our side last answered, or nil when nobody has.
    var lastReplyAt: String? { messages.last { $0.sender != .user }?.createdAt }

    /// The thread to show. A ticket whose question was never stored as a
    /// message starts with the ticket's own text.
    var conversation: [SupportMessage] {
        guard !messages.contains(where: { $0.sender == .user }) else { return messages }
        return [SupportMessage(id: "opening", sender: .user, body: body, createdAt: createdAt)] + messages
    }

    mutating func append(_ message: SupportMessage) { messages.append(message) }

    /// Postgres counts code points, not what Swift calls characters.
    static func length(of text: String) -> Int { text.unicodeScalars.count }
}

/// What support-csat-submit answers.
struct SupportRatingResult: Decodable, Equatable {
    var alreadyRated: Bool?
    var commentSaved: Bool?
    var reEscalated: Bool?
}

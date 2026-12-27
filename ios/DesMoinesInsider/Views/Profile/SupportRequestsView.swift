import SwiftUI
import UIKit

/// The row in Settings. Only for someone signed in: a ticket belongs to an
/// account.
struct SupportRequestsLink: View {
    @State private var auth = AuthService.shared

    var body: some View {
        if auth.isAuthenticated {
            NavigationLink {
                SupportRequestsView()
            } label: {
                Label("Your Requests", systemImage: "bubble.left.and.bubble.right")
            }
        }
    }
}

/// "Your Requests": the support tickets on this account.
struct SupportRequestsView: View {
    @State private var viewModel = SupportRequestsViewModel()
    @State private var auth = AuthService.shared

    var body: some View {
        List {
            if viewModel.requests.isEmpty {
                switch viewModel.state {
                case .loading: loadingRow
                case .failed: failedRow("Couldn't load your requests. Check your connection.")
                case .loaded: emptySections
                }
            } else {
                if viewModel.state == .failed {
                    failedRow("Couldn't refresh your requests. What's below may be out of date.")
                }
                Section {
                    ForEach(viewModel.requests) { request in
                        NavigationLink {
                            SupportThreadView(viewModel: viewModel, requestId: request.id)
                        } label: {
                            SupportRequestRow(request: request)
                        }
                    }
                }
            }
        }
        .navigationTitle("Your Requests")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: auth.signedInUserId) { await reload() }
        .refreshable { await reload() }
    }

    private func reload() async { await viewModel.load(userId: auth.signedInUserId) }

    private var loadingRow: some View {
        Section {
            HStack(spacing: 12) {
                ProgressView()
                Text("Loading your requests").foregroundStyle(.secondary)
            }
            .accessibilityElement(children: .combine)
        }
    }

    private func failedRow(_ text: String) -> some View {
        Section {
            VStack(alignment: .leading, spacing: 8) {
                Text(text).foregroundStyle(.secondary)
                Button("Try Again") { Task { await reload() } }
                    .font(.body.weight(.semibold))
                    .buttonStyle(.borderless)
                    .minHitTarget()
            }
        }
    }

    @ViewBuilder
    private var emptySections: some View {
        Section {
            VStack(alignment: .leading, spacing: 4) {
                Text("Nothing yet")
                Text("A question sent from our website's contact form or support assistant while you're signed in shows up here with our answer. Email is answered by email.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            .accessibilityElement(children: .combine)
        }
        Section {
            Link(destination: Config.siteURL.appendingPathComponent("contact")) {
                Label("Open the Contact Form", systemImage: "safari")
            }
        }
    }
}

private struct SupportRequestRow: View {
    let request: SupportRequest

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(request.title)
                .lineLimit(2)
            Text(request.statusText)
                .font(.subheadline.weight(.medium))
            Text(detail)
                .font(.footnote)
                .foregroundStyle(.secondary)
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }

    private var detail: String {
        if let replied = request.lastReplyAt { return "Last reply \(SupportTime.text(replied))" }
        return "Sent \(SupportTime.text(request.createdAt)), no reply yet"
    }
}

private enum SupportTime {
    static func text(_ iso: String) -> String {
        guard let date = DateParser.parse(iso) else { return "" }
        let style = DesMoinesTime.style(.dateTime.month(.abbreviated).day().year().hour().minute())
        return date.formatted(style) + DesMoinesTime.zoneSuffix(at: date)
    }
}

/// One request: the conversation, the rating when it is resolved, and a reply.
struct SupportThreadView: View {
    let viewModel: SupportRequestsViewModel
    let requestId: String

    var body: some View {
        Group {
            if let request = viewModel.request(requestId) {
                List {
                    Section("Conversation") {
                        ForEach(request.conversation) { message in
                            messageRow(message)
                        }
                    }
                    // A low rating reopens the request; the thanks stays.
                    if request.canBeRated || rating.thanks != nil {
                        ratingSection
                    }
                    replySection(request)
                }
                .scrollDismissesKeyboard(.interactively)
            } else {
                ContentUnavailableView(
                    "Request Not Found",
                    systemImage: "questionmark.bubble",
                    description: Text("It may have been joined with another one in your list.")
                )
            }
        }
        .navigationTitle(viewModel.request(requestId)?.title ?? "Request")
        .navigationBarTitleDisplayMode(.inline)
        .onChange(of: reply.didSend) { _, didSend in
            if didSend { announce("Reply sent") }
        }
        .onChange(of: reply.didFail) { _, didFail in
            if didFail { announce("Your reply didn't send") }
        }
        .onChange(of: rating.thanks) { _, thanks in
            if let thanks { announce(thanks) }
        }
        .onChange(of: rating.failure) { _, text in
            if let text { announce(text) }
        }
    }

    private func messageRow(_ message: SupportMessage) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            VStack(alignment: .leading, spacing: 0) {
                Text(message.senderName)
                    .font(.subheadline.weight(.semibold))
                Text(SupportTime.text(message.createdAt))
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            .accessibilityElement(children: .combine)
            Text(verbatim: message.body)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.vertical, 4)
    }

    // MARK: - Reply

    private var reply: SupportRequestsViewModel.Reply { viewModel.replies[requestId] ?? .init() }

    private func replySection(_ request: SupportRequest) -> some View {
        Section {
            TextField(
                "Type your reply",
                text: Binding(
                    get: { reply.draft },
                    set: { viewModel.setDraft($0, for: requestId) }
                ),
                axis: .vertical
            )
            .lineLimit(3...12)
            .accessibilityLabel("Your reply")

            if let count = reply.countText {
                Text(reply.isTooLong ? "\(count). Shorten it to send." : count)
                    .font(.footnote)
                    .foregroundStyle(reply.isTooLong ? Color.red : Color.secondary)
            }
            if reply.didFail {
                failure("Your reply didn't send. It's still here, so you can try again.")
            }

            sendButton(
                reply.isSending ? "Sending..." : reply.didFail ? "Try Again" : "Send Reply",
                isSending: reply.isSending,
                isEnabled: reply.canSend
            ) { await viewModel.send(requestId) }
        } header: {
            Text(request.isFinished ? "Not sorted? Reply to reopen this" : "Your Reply")
        } footer: {
            if reply.didSend {
                Text("Sent. We'll email you when there's an answer.")
            }
        }
    }

    // MARK: - Rating

    private var rating: SupportRequestsViewModel.Rating { viewModel.ratings[requestId] ?? .init() }

    private var ratingSection: some View {
        Section("How Did We Do?") {
            if let thanks = rating.thanks {
                VStack(alignment: .leading, spacing: 4) {
                    Text(thanks)
                    if rating.isReopened {
                        Text("Sorry it fell short. A person will take another look.")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                }
                .accessibilityElement(children: .combine)
            } else {
                starPicker
                TextField(
                    "Comments (optional)",
                    text: Binding(
                        get: { rating.comment },
                        set: { viewModel.ratings[requestId, default: .init()].comment = $0 }
                    ),
                    axis: .vertical
                )
                .lineLimit(1...6)
                .disabled(rating.isSending)
                if rating.isTooLong {
                    failure("Keep the comment under \(SupportRequest.maxCommentLength) characters.")
                }
                if let text = rating.failure {
                    failure(text)
                }
                sendButton(
                    rating.isSending ? "Sending..." : rating.failure == nil ? "Send Rating" : "Try Again",
                    isSending: rating.isSending,
                    isEnabled: rating.canSend
                ) { await viewModel.rate(requestId) }
            }
        }
    }

    private func setScore(_ score: Int) {
        viewModel.ratings[requestId, default: .init()].score = score
    }

    /// Per-star buttons for touch and one adjustable element for VoiceOver, as
    /// in ReviewsSection.
    private var starPicker: some View {
        let score = rating.score
        return HStack(spacing: 4) {
            ForEach(1...5, id: \.self) { star in
                Button { setScore(star) } label: {
                    Image(systemName: star <= score ? "star.fill" : "star")
                        .font(.title2)
                        .foregroundStyle(star <= score ? Color.accentColor : Color.secondary)
                }
                .buttonStyle(.borderless)
                .minHitTarget()
            }
        }
        .disabled(rating.isSending)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Your rating")
        .accessibilityValue(score == 0 ? "No rating" : "\(score) of 5 stars")
        .accessibilityAdjustableAction { direction in
            switch direction {
            case .increment: setScore(min(5, score + 1))
            case .decrement: setScore(max(1, score - 1))
            @unknown default: break
            }
        }
    }

    // MARK: - Pieces

    private func sendButton(
        _ title: String,
        isSending: Bool,
        isEnabled: Bool,
        action: @escaping () async -> Void
    ) -> some View {
        Button {
            Task { await action() }
        } label: {
            HStack(spacing: 8) {
                if isSending { ProgressView() }
                Text(title).fontWeight(.semibold)
            }
            .frame(minHeight: 44)
        }
        .disabled(!isEnabled)
    }

    private func failure(_ text: String) -> some View {
        Label(text, systemImage: "exclamationmark.circle")
            .font(.subheadline)
            .foregroundStyle(.red)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func announce(_ text: String) {
        UIAccessibility.post(notification: .announcement, argument: text)
    }
}

#Preview {
    NavigationStack { SupportRequestsView() }
}

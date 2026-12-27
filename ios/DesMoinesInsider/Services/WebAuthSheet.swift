import AuthenticationServices
import UIKit

/// The system sign-in sheet (ASWebAuthenticationSession), awaited.
///
/// The SDK can present its own, but hands the system an empty window to
/// present over and gives no way to tell a cancel from a failure without
/// reading its error.
@MainActor
final class WebAuthSheet: NSObject, ASWebAuthenticationPresentationContextProviding {
    private var session: ASWebAuthenticationSession?

    /// Opens `url` and returns the redirect to `callbackScheme`. Throws
    /// `ProviderSignInError.cancelled` when the person closes the sheet.
    func open(_ url: URL, callbackScheme: String) async throws -> URL {
        defer { session = nil }
        return try await withCheckedThrowingContinuation { continuation in
            let reply = Reply(continuation)
            let session = ASWebAuthenticationSession(
                url: url,
                callbackURLScheme: callbackScheme
            ) { @Sendable callback, error in
                if let callback {
                    reply.send(.success(callback))
                } else {
                    let isCancel = (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin
                    reply.send(.failure(isCancel ? ProviderSignInError.cancelled : ProviderSignInError.refused))
                }
            }
            session.presentationContextProvider = self
            self.session = session
            if !session.start() {
                reply.send(.failure(ProviderSignInError.refused))
            }
        }
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        TopPresenter.keyWindow ?? ASPresentationAnchor()
    }

    /// Answers once, from whichever thread gets there first: a session that
    /// could not start may also call its handler.
    private final class Reply: @unchecked Sendable {
        private let lock = NSLock()
        private var continuation: CheckedContinuation<URL, Error>?

        init(_ continuation: CheckedContinuation<URL, Error>) { self.continuation = continuation }

        func send(_ result: Result<URL, Error>) {
            lock.lock()
            let waiting = continuation
            continuation = nil
            lock.unlock()
            waiting?.resume(with: result)
        }
    }
}

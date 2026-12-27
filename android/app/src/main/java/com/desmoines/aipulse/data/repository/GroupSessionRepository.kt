package com.desmoines.aipulse.data.repository

import com.desmoines.aipulse.data.model.SessionParticipant
import com.desmoines.aipulse.data.model.SwipeSession
import com.desmoines.aipulse.data.model.SwipeSessionMatch
import com.desmoines.aipulse.data.remote.GroupSessionRemoteDataSource
import com.desmoines.aipulse.util.UserFacingError
import com.desmoines.aipulse.util.suspendRunCatching
import javax.inject.Inject
import javax.inject.Singleton

/** Hosts / joins group swipe sessions and resolves mutual matches. */
interface GroupSessionRepository {
    suspend fun createSession(hostUserId: String, mode: String): Result<SwipeSession>
    suspend fun joinByCode(code: String, userId: String, displayName: String?): Result<SwipeSession>
    suspend fun fetchSession(sessionId: String): Result<SwipeSession?>
    suspend fun fetchParticipants(sessionId: String): Result<List<SessionParticipant>>
    suspend fun fetchMatches(sessionId: String): Result<List<SwipeSessionMatch>>
    suspend fun endSession(sessionId: String): Result<Unit>
}

/** Why a code can't be joined, in words for the person who typed it. */
class GroupSessionException(override val userMessage: String) : Exception(userMessage), UserFacingError

@Singleton
class GroupSessionRepositoryImpl @Inject constructor(
    private val remote: GroupSessionRemoteDataSource,
) : GroupSessionRepository {

    override suspend fun createSession(hostUserId: String, mode: String): Result<SwipeSession> =
        suspendRunCatching {
            val session = remote.createSession(hostUserId, mode)
            // Host is also a participant.
            remote.addParticipant(session.id, hostUserId, displayName = null)
            session
        }

    override suspend fun joinByCode(code: String, userId: String, displayName: String?): Result<SwipeSession> =
        suspendRunCatching {
            val session = remote.fetchByCode(code)
                ?: throw GroupSessionException("No session found for that code.")
            if (!session.isLive()) throw GroupSessionException("That session has ended or expired.")
            remote.addParticipant(session.id, userId, displayName)
            session
        }

    override suspend fun fetchSession(sessionId: String): Result<SwipeSession?> =
        suspendRunCatching { remote.fetchSession(sessionId) }

    override suspend fun fetchParticipants(sessionId: String): Result<List<SessionParticipant>> =
        suspendRunCatching { remote.fetchParticipants(sessionId) }

    override suspend fun fetchMatches(sessionId: String): Result<List<SwipeSessionMatch>> =
        suspendRunCatching { remote.fetchMatches(sessionId) }

    override suspend fun endSession(sessionId: String): Result<Unit> =
        suspendRunCatching { remote.endSession(sessionId) }
}

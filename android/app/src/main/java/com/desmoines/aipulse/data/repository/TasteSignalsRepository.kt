package com.desmoines.aipulse.data.repository

import com.desmoines.aipulse.data.model.TasteSignal
import com.desmoines.aipulse.data.remote.ForYouRemoteDataSource
import com.desmoines.aipulse.data.remote.TasteSignalsRemoteDataSource
import com.desmoines.aipulse.util.AppLogger
import com.desmoines.aipulse.util.SafeErrorText
import com.desmoines.aipulse.util.suspendRunCatching
import io.github.jan.supabase.postgrest.exception.PostgrestRestException
import javax.inject.Inject
import javax.inject.Singleton

interface TasteSignalsRepository {
    /** The signals by category, or null when this backend doesn't have the function yet. */
    suspend fun fetch(): Result<List<TasteSignal>?>

    /** Remove one category's signals, or all of them for null, and refresh For You. */
    suspend fun forget(category: String?): Result<Unit>
}

@Singleton
class TasteSignalsRepositoryImpl @Inject constructor(
    private val remote: TasteSignalsRemoteDataSource,
    private val forYouRepository: ForYouRepository,
) : TasteSignalsRepository {

    override suspend fun fetch(): Result<List<TasteSignal>?> =
        suspendRunCatching<List<TasteSignal>?> {
            try {
                remote.fetch()
            } catch (error: PostgrestRestException) {
                if (!ForYouRemoteDataSource.isMissingFunction(error.code)) throw error
                null
            }
        }.onFailure { AppLogger.ui.warning("Read taste signals failed: ${SafeErrorText.describe(it)}") }

    override suspend fun forget(category: String?): Result<Unit> =
        suspendRunCatching { remote.forget(category) }
            .onSuccess { forYouRepository.requestRefresh() }
            .onFailure { AppLogger.ui.warning("Remove taste signal failed: ${SafeErrorText.describe(it)}") }
}

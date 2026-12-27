package com.desmoines.aipulse.data.remote

import com.desmoines.aipulse.data.model.TasteSignal
import io.github.jan.supabase.SupabaseClient
import io.github.jan.supabase.postgrest.postgrest
import io.github.jan.supabase.postgrest.rpc
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import javax.inject.Inject
import javax.inject.Singleton

/** Reads and removes the activity get_personalized_recommendations_v2 ranks on. */
@Singleton
class TasteSignalsRemoteDataSource @Inject constructor(
    private val supabaseClient: SupabaseClient?,
) {

    /**
     * No default on [category]. supabase-kt's Json leaves out a property that
     * equals its default, and "clear everything" has to arrive as an explicit
     * null.
     */
    @Serializable
    private data class ForgetParams(
        @SerialName("p_category") val category: String?,
    )

    suspend fun fetch(): List<TasteSignal> {
        val client = supabaseClient ?: throw AuthException.NotConfigured
        return client.postgrest.rpc("get_my_taste_signals").decodeList<TasteSignal>()
    }

    /** Remove one category's signals, or every category's when [category] is null. */
    suspend fun forget(category: String?) {
        val client = supabaseClient ?: throw AuthException.NotConfigured
        client.postgrest.rpc(function = "forget_taste_signal", parameters = ForgetParams(category))
    }
}

package com.desmoines.aipulse.ui.screens.profile

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.desmoines.aipulse.data.model.UserProfile
import com.desmoines.aipulse.data.remote.AccountFunctions
import com.desmoines.aipulse.data.remote.FunctionResponse
import com.desmoines.aipulse.data.remote.SignUpOutcome
import com.desmoines.aipulse.data.repository.AuthRepository
import com.desmoines.aipulse.util.AnalyticsService
import com.desmoines.aipulse.util.AppLogger
import com.desmoines.aipulse.util.AuthAction
import com.desmoines.aipulse.util.AuthErrorMapper
import com.desmoines.aipulse.util.ConsentService
import com.desmoines.aipulse.util.FetchGeneration
import com.desmoines.aipulse.util.OnboardingPreferences
import com.desmoines.aipulse.util.SafeErrorText
import com.desmoines.aipulse.util.SecondFactorGate
import dagger.hilt.android.lifecycle.HiltViewModel
import io.github.jan.supabase.auth.status.SessionStatus
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import javax.inject.Inject

/**
 * ViewModel for Profile screen. Mirrors iOS ProfileViewModel.swift.
 * Manages profile editing, saving, deletion, and sign out.
 */
@HiltViewModel
class ProfileViewModel @Inject constructor(
    private val authRepository: AuthRepository,
    private val onboardingPreferences: OnboardingPreferences,
    private val consentService: ConsentService,
    private val analyticsService: AnalyticsService,
    private val accountFunctions: AccountFunctions,
    private val secondFactorGate: SecondFactorGate,
) : ViewModel() {

    // MARK: - Privacy / Consent (ANDP-067)
    // Exposes the live consent state and the opt-out handlers the Settings screen drives.

    val locationConsent: StateFlow<Boolean> = consentService.locationConsent
    val analyticsConsent: StateFlow<Boolean> = consentService.analyticsConsent

    fun setLocationConsent(enabled: Boolean) = consentService.setLocationConsent(enabled)

    /**
     * "Personalized suggestions" (XPLAT-016): whether For You may rank events
     * from this account's swipes and saves. The same switch as the web's
     * /profile?tab=settings, stored in communication_preferences and checked by
     * get_personalized_recommendations_v2.
     *
     * Unread until the server answers, and still unread after a failed read:
     * this is a consent, so "off" is only shown when the account says off.
     */
    private val _personalization = MutableStateFlow(PreferenceSwitch())
    val personalization: StateFlow<PreferenceSwitch> = _personalization.asStateFlow()

    /** Superseded by a newer read, a write and an account change. */
    private val personalizationReads = FetchGeneration()

    /**
     * Write the switch through and roll it back if the write fails, like the
     * email switches. Nothing is written over a value that hasn't been read.
     */
    fun setPersonalization(enabled: Boolean) {
        val userId = authRepository.currentUserId ?: return
        val current = _personalization.value
        if (userId != fieldsUserId || !current.canToggle || current.enabled == enabled) return
        personalizationReads.bump()
        _personalization.value = PreferenceSwitch(enabled = enabled, isSaving = true)
        viewModelScope.launch {
            val result = authRepository.setPersonalizationEnabled(userId, enabled)
            if (fieldsUserId != userId) return@launch
            _personalization.value =
                if (result.isSuccess) PreferenceSwitch(enabled = enabled)
                else PreferenceSwitch(enabled = current.enabled, error = PERSONALIZATION_SAVE_FAILED_MESSAGE)
        }
    }

    /** Read the switch, or read it again after a failure. */
    fun loadPersonalization() {
        val userId = authRepository.currentUserId ?: return
        if (userId != fieldsUserId || _personalization.value.isSaving) return
        val token = personalizationReads.bump()
        if (_personalization.value.enabled == null) _personalization.value = PreferenceSwitch()
        viewModelScope.launch {
            val result = authRepository.isPersonalizationEnabled(userId)
            if (!personalizationReads.isCurrent(token)) return@launch
            result
                .onSuccess { _personalization.value = PreferenceSwitch(enabled = it) }
                // A failed refresh leaves what was already read alone.
                .onFailure { _personalization.update { if (it.enabled == null) it.copy(loadFailed = true) else it } }
        }
    }

    /**
     * Toggle analytics/telemetry consent. Revoking immediately disables Firebase
     * collection; AdTrackingService drops its queued events via its consent
     * observer, so no non-essential telemetry survives the opt-out.
     */
    fun setAnalyticsConsent(enabled: Boolean) {
        consentService.setAnalyticsConsent(enabled)
        analyticsService.applyConsent()
    }

    // MARK: - Profile Fields

    /** What the form shows. */
    private val _draft = MutableStateFlow(ProfileDraft())
    val draft: StateFlow<ProfileDraft> = _draft.asStateFlow()

    /** The last values known to be on the server; a save writes only what differs from it. */
    private val _saved = MutableStateFlow(ProfileDraft())

    private val _loadState = MutableStateFlow<ProfileLoadState>(ProfileLoadState.Loading)
    val loadState: StateFlow<ProfileLoadState> = _loadState.asStateFlow()

    private val _email = MutableStateFlow("")
    val email: StateFlow<String> = _email.asStateFlow()

    /** Whether the form holds edits the server doesn't have. */
    val isDirty: StateFlow<Boolean> = combine(_draft, _saved) { draft, saved -> draft.patchFrom(saved).isNotEmpty() }
        .stateIn(viewModelScope, SharingStarted.Eagerly, false)

    /** The account the fields belong to. Null when signed out. */
    private var fieldsUserId: String? = null
    private var sessionEmail: String? = null

    // MARK: - State

    private val _profile = MutableStateFlow<UserProfile?>(null)
    val profile: StateFlow<UserProfile?> = _profile.asStateFlow()

    private val _isAuthenticated = MutableStateFlow(false)
    val isAuthenticated: StateFlow<Boolean> = _isAuthenticated.asStateFlow()

    private val _isSaving = MutableStateFlow(false)
    val isSaving: StateFlow<Boolean> = _isSaving.asStateFlow()

    /** Why the last deletion was refused; shown in its own dialog. */
    private val _deletionFailure = MutableStateFlow<AccountDeletionFailure?>(null)
    val deletionFailure: StateFlow<AccountDeletionFailure?> = _deletionFailure.asStateFlow()

    private val _isDeleting = MutableStateFlow(false)
    val isDeleting: StateFlow<Boolean> = _isDeleting.asStateFlow()

    private val _showSaveSuccess = MutableStateFlow(false)
    val showSaveSuccess: StateFlow<Boolean> = _showSaveSuccess.asStateFlow()

    private val _showDeleteConfirmation = MutableStateFlow(false)
    val showDeleteConfirmation: StateFlow<Boolean> = _showDeleteConfirmation.asStateFlow()

    /** Set after a deletion that left a store subscription billing; blocks sign-out until acknowledged. */
    private val _storeSubscriptionNotice = MutableStateFlow<StoreSubscriptionNotice?>(null)
    val storeSubscriptionNotice: StateFlow<StoreSubscriptionNotice?> = _storeSubscriptionNotice.asStateFlow()

    private val _errorMessage = MutableStateFlow<String?>(null)
    val errorMessage: StateFlow<String?> = _errorMessage.asStateFlow()

    val displayName: String get() = _profile.value?.displayName ?: "Guest"
    val initials: String get() = _profile.value?.initials ?: "?"

    init {
        startAuthListener()
    }

    private fun startAuthListener() {
        val sessionFlow = authRepository.sessionStatus ?: run {
            _isAuthenticated.value = false
            return
        }

        viewModelScope.launch {
            sessionFlow.collect { status ->
                when (status) {
                    is SessionStatus.Authenticated -> {
                        if (secondFactorGate.isOwed(status.session)) {
                            // The password alone isn't a sign-in for this
                            // account, so nothing of it is read yet.
                            _isAuthenticated.value = false
                            resetFields(userId = null)
                        } else {
                            _isAuthenticated.value = true
                            sessionEmail = status.session.user?.email
                            loadProfile()
                        }
                    }
                    is SessionStatus.NotAuthenticated -> {
                        _isAuthenticated.value = false
                        resetFields(userId = null)
                    }
                    else -> {}
                }
            }
        }
    }

    // MARK: - Load Profile

    /**
     * Empty every field. Runs on sign-out and whenever the account changes, so
     * one person's phone number is never in the form when the next one saves.
     */
    private fun resetFields(userId: String?) {
        fieldsUserId = userId
        _profile.value = null
        _draft.value = ProfileDraft()
        _saved.value = ProfileDraft()
        _email.value = ""
        _loadState.value = ProfileLoadState.Loading
        personalizationReads.bump()
        _personalization.value = PreferenceSwitch()
        if (userId == null) sessionEmail = null
    }

    /** Read the profile, or read it again. Unsaved edits survive a refresh. */
    fun loadProfile() {
        val userId = authRepository.currentUserId ?: return
        if (fieldsUserId != userId) resetFields(userId)

        loadPersonalization()

        // A refresh over a form that already loaded shows no spinner.
        if (_loadState.value == ProfileLoadState.Failed) _loadState.value = ProfileLoadState.Loading

        viewModelScope.launch {
            val result = authRepository.fetchProfile(userId)
            // The account changed while this was in flight.
            if (fieldsUserId != userId) return@launch
            result
                .onSuccess { profile ->
                    if (profile != null) {
                        applyStored(profile)
                    } else {
                        _profile.value = null
                        _email.value = sessionEmail.orEmpty()
                        _loadState.value = ProfileLoadState.Missing
                    }
                }
                .onFailure {
                    // A failed refresh leaves what was already loaded alone.
                    if (!_loadState.value.canSave) _loadState.value = ProfileLoadState.Failed
                }
        }
    }

    private fun applyStored(profile: UserProfile) {
        val fresh = ProfileDraft.from(profile)
        _draft.value = _draft.value.rebase(before = _saved.value, fresh = fresh)
        _saved.value = fresh
        _profile.value = profile
        _email.value = profile.email ?: sessionEmail.orEmpty()
        _loadState.value = ProfileLoadState.Loaded
    }

    // MARK: - Field Setters

    fun setFirstName(value: String) = _draft.update { it.copy(firstName = value) }
    fun setLastName(value: String) = _draft.update { it.copy(lastName = value) }
    fun setPhone(value: String) = _draft.update { it.copy(phone = value) }
    fun setLocation(value: String) = _draft.update { it.copy(location = value) }

    fun toggleInterest(id: String) = _draft.update {
        it.copy(interests = if (id in it.interests) it.interests - id else it.interests + id)
    }

    // MARK: - Save Profile

    /**
     * Write the changed fields. Does nothing unless the profile loaded (or is
     * known not to exist): a form that never loaded is blank, and saving it
     * used to blank the row on every platform.
     */
    fun saveProfile() {
        val userId = authRepository.currentUserId ?: return
        if (userId != fieldsUserId || !_loadState.value.canSave || _isSaving.value) return
        val submitted = _draft.value
        val patch = submitted.patchFrom(_saved.value)
        if (patch.isEmpty()) return

        _isSaving.value = true
        _errorMessage.value = null

        viewModelScope.launch {
            val created = if (_loadState.value == ProfileLoadState.Missing) createMissingRow(userId) else Result.success(Unit)
            val result = created.fold(
                onSuccess = { authRepository.updateProfile(userId, patch) },
                onFailure = { Result.failure(it) },
            )
            if (fieldsUserId == userId) {
                result
                    .onSuccess { stored ->
                        // What was submitted is now the baseline, so anything
                        // typed during the save still counts as unsaved.
                        _saved.value = submitted
                        applyStored(stored)
                        _showSaveSuccess.value = true
                    }
                    .onFailure { _errorMessage.value = AuthErrorMapper.message(it, AuthAction.SAVE_PROFILE) }
            }
            _isSaving.value = false
        }
    }

    private suspend fun createMissingRow(userId: String): Result<Unit> =
        authRepository.createProfile(
            userId = userId,
            email = sessionEmail.orEmpty(),
            firstName = null,
            lastName = null,
            interests = null,
        ).let { result ->
            // Another client created it since the load. The patch still applies.
            if (result.exceptionOrNull()?.let(SignUpOutcome::isUniqueViolation) == true) Result.success(Unit) else result
        }

    // MARK: - Delete Account

    fun requestDeleteConfirmation() {
        _showDeleteConfirmation.value = true
    }

    fun dismissDeleteConfirmation() {
        _showDeleteConfirmation.value = false
    }

    fun deleteAccount() {
        _isDeleting.value = true
        _deletionFailure.value = null
        _showDeleteConfirmation.value = false

        viewModelScope.launch {
            try {
                // XPLAT-001: this used to POST an empty body, which the
                // delete-user-account function has rejected with a 400 since the
                // two-step confirmation flow (SEC-025) landed. Nothing was ever
                // deleted and Apple/Google both require in-app deletion to work.
                val requested = accountFunctions.invoke(
                    DELETE_FUNCTION,
                    buildJsonObject { put("action", "request") },
                )
                val token = if (requested.isSuccess) confirmationToken(requested.body) else null
                if (token.isNullOrEmpty()) {
                    refuseDeletion(requested)
                } else {
                    val confirmed = accountFunctions.invoke(
                        DELETE_FUNCTION,
                        buildJsonObject {
                            put("action", "confirm")
                            put("confirmation_token", token)
                        },
                    )
                    if (confirmed.isSuccess) finishDeletion(confirmed.body) else refuseDeletion(confirmed)
                }
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (e: Exception) {
                AppLogger.ui.error("Failed to delete account: ${SafeErrorText.describe(e)}")
                _deletionFailure.value =
                    AccountDeletionFailure(AuthErrorMapper.message(e, AuthAction.DELETE_ACCOUNT))
            }

            _isDeleting.value = false
        }
    }

    private fun confirmationToken(body: String): String? =
        runCatching {
            Json.parseToJsonElement(body).jsonObject["confirmation_token"]?.jsonPrimitive?.contentOrNull
        }.getOrNull()

    private fun refuseDeletion(response: FunctionResponse) {
        AppLogger.ui.error("delete-user-account answered ${response.status}")
        _deletionFailure.value = AccountDeletionFailure.classify(response)
    }

    fun dismissDeletionFailure() { _deletionFailure.value = null }

    /**
     * Acts on the `confirm` response (AND-OVH-010).
     *
     * The function only reports success once auth.users is gone, so anything
     * else must not sign the user out of a live account. When a store
     * subscription is still billing, the sign-out waits for the user to
     * acknowledge [storeSubscriptionNotice]: signing out first would drop them
     * on the guest screen with no idea that Google Play keeps charging.
     */
    internal suspend fun finishDeletion(confirmedBody: String) {
        val result = AccountDeletionResponse.parse(confirmedBody)
        if (!result.succeeded) {
            throw IllegalStateException("delete-user-account answered 2xx without success")
        }
        val notice = result.notice
        if (notice != null) {
            _storeSubscriptionNotice.value = notice
        } else {
            authRepository.signOut()
        }
    }

    /**
     * The user has seen the store-subscription warning. The account is already
     * deleted, so this only finishes the local sign-out it was holding back.
     */
    fun acknowledgeStoreSubscriptionNotice() {
        if (_storeSubscriptionNotice.value == null) return
        _storeSubscriptionNotice.value = null
        viewModelScope.launch {
            authRepository.signOut()
        }
    }

    // MARK: - Export Data (XPLAT-007)

    private val _isExporting = MutableStateFlow(false)
    val isExporting: StateFlow<Boolean> = _isExporting.asStateFlow()

    /** A downloaded export waiting for the user to choose a file; the screen opens the picker. */
    private val _pendingExport = MutableStateFlow<PendingDataExport?>(null)
    val pendingExport: StateFlow<PendingDataExport?> = _pendingExport.asStateFlow()

    /** Shown after a successful save. */
    private val _exportNotice = MutableStateFlow<String?>(null)
    val exportNotice: StateFlow<String?> = _exportNotice.asStateFlow()

    /**
     * Fetch the user's data from export-user-data. The handler reads no request
     * body and takes the user id from the JWT, so there is nothing to send.
     */
    fun exportData() {
        if (_isExporting.value || _pendingExport.value != null) return
        _isExporting.value = true
        _errorMessage.value = null
        _exportNotice.value = null

        viewModelScope.launch {
            try {
                // functions() throws on a non-2xx; AccountFunctions turns that
                // back into a status and body so every answer is classified.
                val response = accountFunctions.invoke("export-user-data")
                handleExportResponse(response.status, response.body)
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (e: Exception) {
                AppLogger.ui.error("Failed to export account data: ${SafeErrorText.describe(e)}")
                _errorMessage.value = AuthErrorMapper.message(e, AuthAction.EXPORT_DATA)
            }
            _isExporting.value = false
        }
    }

    internal fun handleExportResponse(status: Int, body: String) {
        when (val outcome = DataExportResponse.classify(status, body)) {
            is DataExportOutcome.Ready -> _pendingExport.value = PendingDataExport(
                json = outcome.json,
                fileName = DataExportResponse.fileName(),
                tablesWithData = outcome.tablesWithData,
                tablesConsidered = outcome.tablesConsidered,
                unavailableCount = outcome.unavailableCount,
            )
            DataExportOutcome.NotAvailable -> _errorMessage.value = DataExportResponse.NOT_AVAILABLE_MESSAGE
            DataExportOutcome.NotSignedIn -> _errorMessage.value = DataExportResponse.NOT_SIGNED_IN_MESSAGE
            is DataExportOutcome.Failed -> {
                AppLogger.ui.error("export-user-data answered ${outcome.status}")
                _errorMessage.value = "Could not export your data (error ${outcome.status}). " +
                    "Try again, or email ${DataExportResponse.PRIVACY_EMAIL}."
            }
        }
    }

    /** The screen opened the file picker for [pendingExport]. */
    fun markExportPickerShown() {
        _pendingExport.value = _pendingExport.value?.copy(pickerShown = true)
    }

    /**
     * The save step ended. The export is dropped from memory in every case: it
     * is the user's whole account, and a cancelled save is a decision, not
     * something to retry behind their back.
     */
    fun finishExport(result: DataExportSaveResult) {
        val export = _pendingExport.value ?: return
        _pendingExport.value = null
        when (result) {
            DataExportSaveResult.SAVED -> _exportNotice.value = DataExportResponse.savedMessage(export)
            DataExportSaveResult.FAILED -> _errorMessage.value = DataExportResponse.SAVE_FAILED_MESSAGE
            DataExportSaveResult.CANCELLED -> Unit
        }
    }

    fun dismissExportNotice() { _exportNotice.value = null }

    // MARK: - Sign Out

    fun signOut() {
        viewModelScope.launch {
            authRepository.signOut().onFailure { error ->
                _errorMessage.value = AuthErrorMapper.message(error, AuthAction.SIGN_OUT)
            }
        }
    }

    // MARK: - Dialogs

    fun dismissSaveSuccess() {
        _showSaveSuccess.value = false
    }

    fun clearError() {
        _errorMessage.value = null
    }

    // MARK: - Debug

    fun resetOnboarding() {
        viewModelScope.launch {
            onboardingPreferences.resetOnboarding()
        }
    }

    companion object {
        const val PERSONALIZATION_SAVE_FAILED_MESSAGE =
            "Could not save your suggestions preference. Check your connection and try again."

        private const val DELETE_FUNCTION = "delete-user-account"
    }
}

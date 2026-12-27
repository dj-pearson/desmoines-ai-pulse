package com.desmoines.aipulse.ui.screens.profile

import com.desmoines.aipulse.data.model.UserProfile
import com.desmoines.aipulse.data.repository.AuthRepository
import com.desmoines.aipulse.testing.TestSessions
import com.desmoines.aipulse.util.AuthAction
import com.desmoines.aipulse.util.ConsentService
import com.desmoines.aipulse.util.SecondFactorGate
import io.github.jan.supabase.auth.status.SessionSource
import io.github.jan.supabase.auth.status.SessionStatus
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import java.io.IOException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test

/** A profile that didn't load must never be saved, and one person's fields must never reach another's row. */
@OptIn(ExperimentalCoroutinesApi::class)
class ProfileViewModelFieldsTest {

    private val dispatcher = StandardTestDispatcher()
    private val authRepository = mockk<AuthRepository>(relaxed = true)
    private val status = MutableStateFlow<SessionStatus>(SessionStatus.Initializing)

    private val ada = UserProfile(
        id = "p1", userId = "user-1", email = "ada@example.com",
        firstName = "Ada", lastName = "Lovelace", phone = "515-555-0100", location = "Beaverdale",
        interests = listOf("Food", "music"),
        createdAt = "2026-01-01T00:00:00Z", updatedAt = "2026-01-01T00:00:00Z",
    )

    @BeforeEach
    fun setup() {
        Dispatchers.setMain(dispatcher)
        every { authRepository.sessionStatus } returns status
        every { authRepository.currentUserId } answers {
            (status.value as? SessionStatus.Authenticated)?.session?.user?.id
        }
        coEvery { authRepository.isPersonalizationEnabled(any()) } returns Result.success(false)
        coEvery { authRepository.fetchProfile("user-1") } returns Result.success(ada)
        coEvery { authRepository.updateProfile(any(), any()) } returns Result.success(ada)
        coEvery { authRepository.createProfile(any(), any(), any(), any(), any()) } returns Result.success(Unit)
    }

    @AfterEach
    fun tearDown() = Dispatchers.resetMain()

    private fun signedIn(id: String = "user-1", factors: Boolean = false) {
        status.value = SessionStatus.Authenticated(
            TestSessions.session(userId = id, factors = if (factors) listOf(TestSessions.factor()) else emptyList()),
            SessionSource.Storage,
        )
    }

    private fun viewModel(): ProfileViewModel {
        val consent = mockk<ConsentService>(relaxed = true)
        every { consent.locationConsent } returns MutableStateFlow(false)
        every { consent.analyticsConsent } returns MutableStateFlow(false)
        return ProfileViewModel(authRepository, mockk(relaxed = true), consent, mockk(relaxed = true), mockk(), SecondFactorGate())
    }

    @Test
    fun `a failed load then a save writes nothing`() = runTest(dispatcher) {
        coEvery { authRepository.fetchProfile("user-1") } returns Result.failure(IOException("offline"))
        signedIn()
        val vm = viewModel()
        advanceUntilIdle()

        assertEquals(ProfileLoadState.Failed, vm.loadState.value)
        vm.setFirstName("Ada")
        vm.saveProfile()
        advanceUntilIdle()

        coVerify(exactly = 0) { authRepository.updateProfile(any(), any()) }
        coVerify(exactly = 0) { authRepository.createProfile(any(), any(), any(), any(), any()) }
    }

    @Test
    fun `Try again loads the profile`() = runTest(dispatcher) {
        coEvery { authRepository.fetchProfile("user-1") } returnsMany
            listOf(Result.failure(IOException("offline")), Result.success(ada))
        signedIn()
        val vm = viewModel()
        advanceUntilIdle()
        vm.loadProfile()
        advanceUntilIdle()

        assertEquals(ProfileLoadState.Loaded, vm.loadState.value)
        assertEquals("Lovelace", vm.draft.value.lastName)
    }

    @Test
    fun `a save holds only what changed, and a cleared field is null`() = runTest(dispatcher) {
        signedIn()
        val vm = viewModel()
        advanceUntilIdle()
        assertFalse(vm.isDirty.value)

        vm.setFirstName("Augusta")
        vm.setPhone("")
        advanceUntilIdle()
        assertTrue(vm.isDirty.value)
        vm.saveProfile()
        advanceUntilIdle()

        coVerify(exactly = 1) {
            authRepository.updateProfile(
                "user-1",
                JsonObject(mapOf("first_name" to JsonPrimitive("Augusta"), "phone" to JsonNull)),
            )
        }
    }

    @Test
    fun `an interest is saved as its shared id`() = runTest(dispatcher) {
        signedIn()
        val vm = viewModel()
        advanceUntilIdle()
        assertTrue("food" in vm.draft.value.interests)

        vm.toggleInterest("food")
        vm.saveProfile()
        advanceUntilIdle()

        coVerify {
            authRepository.updateProfile("user-1", JsonObject(mapOf("interests" to JsonArray(listOf(JsonPrimitive("music"))))))
        }
    }

    @Test
    fun `switching accounts empties the fields`() = runTest(dispatcher) {
        coEvery { authRepository.fetchProfile("user-2") } returns Result.failure(IOException("offline"))
        signedIn()
        val vm = viewModel()
        advanceUntilIdle()
        assertEquals("515-555-0100", vm.draft.value.phone)

        signedIn("user-2")
        advanceUntilIdle()
        assertEquals(ProfileDraft(), vm.draft.value)

        status.value = SessionStatus.NotAuthenticated(isSignOut = true)
        advanceUntilIdle()
        assertEquals(ProfileDraft(), vm.draft.value)
        assertEquals("", vm.email.value)
    }

    @Test
    fun `a load that returns for the previous account is ignored`() = runTest(dispatcher) {
        val slow = CompletableDeferred<Result<UserProfile?>>()
        coEvery { authRepository.fetchProfile("user-1") } coAnswers { slow.await() }
        coEvery { authRepository.fetchProfile("user-2") } returns Result.success(null)
        signedIn()
        val vm = viewModel()
        advanceUntilIdle()
        signedIn("user-2")
        advanceUntilIdle()

        slow.complete(Result.success(ada))
        advanceUntilIdle()

        assertEquals(ProfileDraft(), vm.draft.value)
        assertEquals(ProfileLoadState.Missing, vm.loadState.value)
    }

    @Test
    fun `a refresh keeps unsaved edits`() = runTest(dispatcher) {
        signedIn()
        val vm = viewModel()
        advanceUntilIdle()
        vm.setLocation("Drake")
        coEvery { authRepository.fetchProfile("user-1") } returns Result.success(ada.copy(phone = "515-555-0199"))
        vm.loadProfile()
        advanceUntilIdle()

        assertEquals("Drake", vm.draft.value.location)
        assertEquals("515-555-0199", vm.draft.value.phone)
    }

    @Test
    fun `an account with no row gets one before the patch`() = runTest(dispatcher) {
        coEvery { authRepository.fetchProfile("user-1") } returns Result.success(null)
        signedIn()
        val vm = viewModel()
        advanceUntilIdle()
        vm.setFirstName("Ada")
        vm.saveProfile()
        advanceUntilIdle()

        coVerify(exactly = 1) { authRepository.createProfile("user-1", "ada@example.com", null, null, null) }
        coVerify(exactly = 1) { authRepository.updateProfile("user-1", any()) }
    }

    @Test
    fun `a refused save says so and keeps the edits`() = runTest(dispatcher) {
        coEvery { authRepository.updateProfile(any(), any()) } returns
            Result.failure(com.desmoines.aipulse.data.remote.ProfileNotSavedException())
        signedIn()
        val vm = viewModel()
        advanceUntilIdle()
        vm.setFirstName("Augusta")
        vm.saveProfile()
        advanceUntilIdle()

        assertEquals(AuthAction.SAVE_PROFILE.fallback, vm.errorMessage.value)
        assertFalse(vm.showSaveSuccess.value)
        assertEquals("Augusta", vm.draft.value.firstName)
    }

    @Test
    fun `nothing is read while the two-step code is owed`() = runTest(dispatcher) {
        signedIn(factors = true)
        val vm = viewModel()
        advanceUntilIdle()

        assertFalse(vm.isAuthenticated.value)
        coVerify(exactly = 0) { authRepository.fetchProfile(any()) }
        coVerify(exactly = 0) { authRepository.isPersonalizationEnabled(any()) }
    }
}

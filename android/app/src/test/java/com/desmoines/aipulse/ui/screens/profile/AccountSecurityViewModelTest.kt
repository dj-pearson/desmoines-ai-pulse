package com.desmoines.aipulse.ui.screens.profile

import androidx.fragment.app.FragmentActivity
import com.desmoines.aipulse.data.remote.AccountFunctions
import com.desmoines.aipulse.data.remote.FunctionResponse
import com.desmoines.aipulse.data.repository.AuthRepository
import com.desmoines.aipulse.testing.TestSessions
import com.desmoines.aipulse.util.BiometricAuthService
import com.desmoines.aipulse.util.SecondFactorGate
import io.github.jan.supabase.auth.SignOutScope
import io.github.jan.supabase.auth.status.SessionSource
import io.github.jan.supabase.auth.status.SessionStatus
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import io.mockk.verify
import java.io.File
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test

@OptIn(ExperimentalCoroutinesApi::class)
class AccountSecurityViewModelTest {

    private val dispatcher = StandardTestDispatcher()
    private val repository = mockk<AuthRepository>(relaxed = true)
    private val biometric = mockk<BiometricAuthService>(relaxed = true)
    private val functions = mockk<AccountFunctions>()
    private val activity = mockk<FragmentActivity>()
    private var lockEnabled = false

    @BeforeEach
    fun setup() {
        Dispatchers.setMain(dispatcher)
        session()
        every { biometric.isEnabled } answers { lockEnabled }
        every { biometric.isAvailable } returns true
        every { biometric.canUnlock } returns true
        every { biometric.needsEnrollment } returns false
        every { biometric.enable() } answers { lockEnabled = true }
        every { biometric.disable() } answers { lockEnabled = false }
        coEvery { functions.invoke(any(), any()) } returns FunctionResponse(200, "{}")
        coEvery { repository.sendPasswordCode() } returns Result.success(Unit)
        coEvery { repository.updatePassword(any(), any()) } returns Result.success(Unit)
        coEvery { repository.resetPassword(any()) } returns Result.success(Unit)
        coEvery { repository.signOut(any()) } returns Result.success(Unit)
    }

    @AfterEach
    fun tearDown() = Dispatchers.resetMain()

    private fun session(providers: List<String> = listOf("email"), twoStep: Boolean = false) {
        val session = TestSessions.session(
            aal = "aal2",
            providers = providers,
            factors = if (twoStep) listOf(TestSessions.factor()) else emptyList(),
        )
        every { repository.sessionStatus } returns flowOf(SessionStatus.Authenticated(session, SessionSource.Storage))
    }

    private fun viewModel() = AccountSecurityViewModel(repository, biometric, SecondFactorGate(), functions)

    private fun promptAnswers(success: Boolean) {
        coEvery { biometric.authenticate(any(), any(), any(), any(), any()) } returns success
    }

    // MARK: - Biometric lock

    @Test
    fun `the lock turns on only after the prompt succeeds`() = runTest(dispatcher) {
        val vm = viewModel()
        promptAnswers(false)
        vm.setBiometricEnabled(true, activity)
        advanceUntilIdle()
        verify(exactly = 0) { biometric.enable() }
        assertFalse(vm.isBiometricEnabled.value)

        promptAnswers(true)
        vm.setBiometricEnabled(true, activity)
        advanceUntilIdle()
        verify(exactly = 1) { biometric.enable() }
        assertTrue(vm.isBiometricEnabled.value)
    }

    @Test
    fun `turning it off asks for the same check`() = runTest(dispatcher) {
        lockEnabled = true
        val vm = viewModel()
        promptAnswers(false)
        vm.setBiometricEnabled(false, activity)
        advanceUntilIdle()
        assertTrue(vm.isBiometricEnabled.value)

        promptAnswers(true)
        vm.setBiometricEnabled(false, activity)
        advanceUntilIdle()
        assertFalse(vm.isBiometricEnabled.value)
    }

    @Test
    fun `availability is read again on resume`() {
        every { biometric.isAvailable } returns false
        every { biometric.needsEnrollment } returns true
        val vm = viewModel()
        assertEquals(BiometricAvailability.NOT_ENROLLED, vm.biometricAvailability.value)

        every { biometric.isAvailable } returns true
        vm.refreshBiometric()
        assertEquals(BiometricAvailability.AVAILABLE, vm.biometricAvailability.value)
    }

    /**
     * The row was built once before and never shown: its arguments had defaults
     * and the call site passed none of them. They have no defaults now, so
     * this also fails if someone gives them some.
     */
    @Test
    fun `the biometric row is wired to this ViewModel`() {
        val root = generateSequence(File("").absoluteFile) { it.parentFile }
            .first { File(it, "src/main/AndroidManifest.xml").exists() }
        fun source(path: String) = File(root, "src/main/java/com/desmoines/aipulse/$path").readText()

        val call = source("ui/navigation/FlowDestinations.kt").substringAfter("AccountSecurityScreen(\n").substringBefore("\n        )")
        listOf(
            "biometricAvailability = biometricAvailability",
            "isBiometricEnabled = isBiometricEnabled",
            "viewModel.setBiometricEnabled(enabled, it)",
        ).forEach { assertTrue(it in call, "AccountSecurityScreen is called without: $it") }

        val signature = source("ui/screens/profile/AccountSecurityScreen.kt")
            .substringAfter("fun AccountSecurityScreen(").substringBefore("\n) {")
        assertFalse("=" in signature.replace("->", ""), "a default argument hides a dropped one")
        assertTrue("navController.navigate(Route.AccountSecurity.route)" in source("ui/navigation/FlowDestinations.kt"))
    }

    // MARK: - Password

    private fun AccountSecurityViewModel.fillPassword() {
        setCode("123 456")
        setNewPassword("Abcdefg1!")
        setConfirmPassword("Abcdefg1!")
    }

    @Test
    fun `the new password goes with the emailed code, then other sessions end`() = runTest(dispatcher) {
        val vm = viewModel()
        advanceUntilIdle()
        vm.sendPasswordCode()
        advanceUntilIdle()
        assertTrue(vm.state.value.isChangingPassword)

        vm.fillPassword()
        vm.changePassword()
        advanceUntilIdle()

        coVerify(exactly = 1) { repository.updatePassword("Abcdefg1!", "123456") }
        coVerify(exactly = 1) { repository.signOut(SignOutScope.OTHERS) }
        assertEquals(AccountSecurityViewModel.PASSWORD_CHANGED, vm.state.value.passwordNotice)
        assertEquals("", vm.state.value.newPassword)
        assertFalse(vm.state.value.isChangingPassword)
    }

    @Test
    fun `a password the server would refuse isn't sent`() = runTest(dispatcher) {
        val vm = viewModel()
        advanceUntilIdle()
        vm.fillPassword()
        vm.setNewPassword("Password1")
        vm.setConfirmPassword("Password1")
        vm.changePassword()
        advanceUntilIdle()
        coVerify(exactly = 0) { repository.updatePassword(any(), any()) }
        assertEquals("Add a symbol, like ! or -.", vm.state.value.passwordError)
    }

    @Test
    fun `a wrong code keeps the form and signs nobody out`() = runTest(dispatcher) {
        coEvery { repository.updatePassword(any(), any()) } returns
            Result.failure(TestSessions.authError("reauthentication_not_valid"))
        val vm = viewModel()
        advanceUntilIdle()
        vm.fillPassword()
        vm.changePassword()
        advanceUntilIdle()
        assertEquals("That code didn't match or has expired. Send a new one.", vm.state.value.passwordError)
        assertEquals("Abcdefg1!", vm.state.value.newPassword)
        coVerify(exactly = 0) { repository.signOut(any()) }
    }

    @Test
    fun `a changed password with other devices still in says both`() = runTest(dispatcher) {
        coEvery { repository.signOut(SignOutScope.OTHERS) } returns Result.failure(IOException("x"))
        val vm = viewModel()
        advanceUntilIdle()
        vm.fillPassword()
        vm.changePassword()
        advanceUntilIdle()
        assertEquals(AccountSecurityViewModel.PASSWORD_CHANGED_OTHERS_STAY, vm.state.value.passwordNotice)
    }

    @Test
    fun `an Apple-only account sets a password by email`() = runTest(dispatcher) {
        session(providers = listOf("apple"), twoStep = true)
        val vm = viewModel()
        advanceUntilIdle()
        assertFalse(vm.state.value.hasPassword)
        assertTrue(vm.state.value.isTwoStepOn)

        vm.requestPasswordLink()
        advanceUntilIdle()
        coVerify(exactly = 1) { repository.resetPassword("ada@example.com") }
        assertEquals("A link to set a password is on its way to ada@example.com.", vm.state.value.passwordNotice)
    }

    // MARK: - Other devices

    @Test
    fun `a failure to sign out other devices doesn't claim it worked`() = runTest(dispatcher) {
        coEvery { repository.signOut(SignOutScope.OTHERS) } returns Result.failure(IOException("x"))
        val vm = viewModel()
        advanceUntilIdle()
        vm.signOutOtherDevices()
        advanceUntilIdle()
        assertEquals(AccountSecurityViewModel.OTHERS_FAILED, vm.state.value.othersError)
        assertNull(vm.state.value.othersNotice)
    }
}

package com.desmoines.aipulse

import android.view.WindowManager
import androidx.hilt.navigation.compose.hiltViewModel
import io.github.jan.supabase.auth.SignOutScope
import io.github.jan.supabase.auth.status.SessionStatus
import com.desmoines.aipulse.ui.screens.auth.FinishSetupScreen
import com.desmoines.aipulse.ui.screens.auth.FinishSetupViewModel
import com.desmoines.aipulse.ui.screens.auth.TwoStepScreen
import com.desmoines.aipulse.ui.screens.auth.TwoStepViewModel
import com.desmoines.aipulse.util.AuthAction
import com.desmoines.aipulse.util.AuthErrorMapper
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.AlertDialog
import androidx.compose.ui.window.Dialog
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.windowsizeclass.ExperimentalMaterial3WindowSizeClassApi
import androidx.compose.material3.windowsizeclass.calculateWindowSizeClass
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Notifications
import androidx.compose.material.icons.filled.Warning
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.lifecycleScope
import com.desmoines.aipulse.ui.components.BiometricLockScreen
import com.desmoines.aipulse.ui.components.ForceUpdateScreen
import com.desmoines.aipulse.ui.components.PermissionPrimingCard
import com.desmoines.aipulse.ui.screens.MainScreen
import com.desmoines.aipulse.ui.screens.onboarding.OnboardingScreen
import com.desmoines.aipulse.ui.theme.DesMoinesInsiderTheme
import com.desmoines.aipulse.ui.theme.ThemeCrossfadeContainer
import com.desmoines.aipulse.ui.theme.ThemeMode
import com.desmoines.aipulse.util.BiometricAuthService
import com.desmoines.aipulse.util.BiometricLockController
import com.desmoines.aipulse.data.remote.SupabaseClientProvider
import com.desmoines.aipulse.data.repository.AuthRepository
import com.desmoines.aipulse.util.AuthCallback
import com.desmoines.aipulse.util.AuthCallbackNotices
import com.desmoines.aipulse.util.AuthCallbackRouter
import com.desmoines.aipulse.util.DeepLinkHandler
import com.desmoines.aipulse.util.NetworkMonitor
import com.desmoines.aipulse.util.OnboardingPreferences
import com.desmoines.aipulse.util.PasswordRecoveryGate
import com.desmoines.aipulse.util.PushNotificationService
import com.desmoines.aipulse.util.ReminderSync
import com.desmoines.aipulse.util.RootDetector
import com.desmoines.aipulse.util.ShortcutDispatcher
import com.desmoines.aipulse.util.VersionCheckService
import dagger.hilt.android.AndroidEntryPoint
import io.github.jan.supabase.auth.auth
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import javax.inject.Inject

@AndroidEntryPoint
class MainActivity : FragmentActivity() {

    @Inject
    lateinit var networkMonitor: NetworkMonitor

    @Inject
    lateinit var onboardingPreferences: OnboardingPreferences

    @Inject
    lateinit var deepLinkHandler: DeepLinkHandler

    @Inject
    lateinit var shortcutDispatcher: ShortcutDispatcher

    @Inject
    lateinit var biometricAuthService: BiometricAuthService

    @Inject
    lateinit var biometricLockController: BiometricLockController

    @Inject
    lateinit var authRepository: AuthRepository

    @Inject
    lateinit var versionCheckService: VersionCheckService

    @Inject
    lateinit var authCallbackNotices: AuthCallbackNotices

    @Inject
    lateinit var passwordRecoveryGate: PasswordRecoveryGate

    @Inject
    lateinit var reminderSync: ReminderSync

    @OptIn(ExperimentalMaterial3WindowSizeClassApi::class)
    override fun onCreate(savedInstanceState: Bundle?) {
        // AND-OVH-024. Must run before super.onCreate: it reads the
        // Theme.DesMoinesInsider.Starting launch theme from the manifest and
        // then applies postSplashScreenTheme, so the splash background matches
        // light or dark instead of flashing white.
        installSplashScreen()
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()

        // AND-AUDIT-007 AC1. The lock used to be raised inside
        // LaunchedEffect(Unit), which runs once per composition - so backgrounding
        // the app and returning left it unlocked and the lock was theatre after
        // the first unlock. ON_STOP/ON_START is the pair that corresponds to a
        // real background cycle; ON_PAUSE would also fire for the unlock prompt
        // itself and for any dialog over the activity.
        biometricLockController.lockOnLaunch()
        lifecycle.addObserver(object : DefaultLifecycleObserver {
            override fun onStop(owner: LifecycleOwner) {
                biometricLockController.onEnteredBackground()
            }

            override fun onStart(owner: LifecycleOwner) {
                biometricLockController.onEnteredForeground()
                lifecycleScope.launch { reminderSync.onForeground() }
            }
        })

        // Handle deep link from the launch intent, on a fresh launch only
        // (AND-OVH-021). A recreated activity (rotation, process death) gets
        // the launch intent back from the system, not the copy we cleared, so
        // re-handling it here pushed the same detail screen again on every
        // rotation and replayed an auth callback whose code was already spent.
        if (savedInstanceState == null) {
            handleDeepLinkIntent(intent)
        }

        // The lock protects the session, so it follows the session.
        authRepository.sessionStatus?.let { sessionStatus ->
            lifecycleScope.launch { sessionStatus.collect(biometricLockController::onSessionStatus) }
        }

        // Someone who locks the app doesn't want it readable in Recents either.
        lifecycleScope.launch {
            biometricAuthService.enabledState.collect { enabled ->
                if (enabled) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
                else window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
            }
        }

        setContent {
            val windowSizeClass = calculateWindowSizeClass(this)

            // TODO: persist ThemeMode to DataStore and read here; defaulting
            // to System preserves existing behavior while the container lets
            // future theme changes crossfade smoothly.
            ThemeCrossfadeContainer(themeMode = ThemeMode.System) { _ ->
                // Launch-time version gate. Fails open; only blocks when the backend
                // explicitly returns forceUpgrade=true.
                val versionState by versionCheckService.state.collectAsStateWithLifecycle()
                LaunchedEffect(Unit) { versionCheckService.check() }
                if (versionState.forceUpgrade) {
                    ForceUpdateScreen(message = versionState.message) {
                        runCatching {
                            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(versionState.storeUrl)))
                        }
                    }
                    return@ThemeCrossfadeContainer
                }

                var isCheckingOnboarding by remember { mutableStateOf(true) }
                var showOnboarding by remember { mutableStateOf(false) }

                // Root detection warning
                var showRootWarning by remember { mutableStateOf(false) }
                var rootWarningDismissed by remember { mutableStateOf(false) }

                // Biometric lock screen. State lives in the controller, not in
                // a composition-scoped remember, so it survives the activity
                // being stopped and restarted - which is the whole bug.
                val isBiometricLocked by biometricLockController.isLocked.collectAsStateWithLifecycle()
                val biometricFailure by biometricLockController.lastFailure.collectAsStateWithLifecycle()

                // Check onboarding, root detection, and biometric on launch
                LaunchedEffect(Unit) {
                    val completed = onboardingPreferences.hasCompletedOnboarding.first()
                    showOnboarding = !completed
                    isCheckingOnboarding = false

                    // Root detection (non-blocking warning). ~30 File.exists()
                    // and canWrite() probes, so it runs off the main thread --
                    // LaunchedEffect dispatches on Main and this sits directly
                    // in the cold-start path.
                    if (withContext(Dispatchers.IO) { RootDetector.isRooted }) {
                        showRootWarning = true
                    }

                }

                // Ask for POST_NOTIFICATIONS once the user is past onboarding.
                // Nothing requested it before, so on API 33+ the permission
                // could never be granted and every event reminder and push was
                // dropped by the permission check inside the notification code.
                //
                // AND-AUDIT-017: the system dialog is no longer the first thing
                // the user sees. PermissionPrimingCard was built for exactly this
                // and had no call sites, so the prompt shipped with no explanation
                // of what it was for. Android only presents POST_NOTIFICATIONS a
                // couple of times before it stops asking, so an unexplained prompt
                // is not a neutral default - a decline here is close to permanent.
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    var showNotificationPriming by remember { mutableStateOf(false) }
                    val notificationPermission = rememberLauncherForActivityResult(
                        ActivityResultContracts.RequestPermission()
                    ) { /* Declining is fine; reminders stay off until enabled in Settings. */ }

                    LaunchedEffect(isCheckingOnboarding, showOnboarding) {
                        if (!isCheckingOnboarding && !showOnboarding &&
                            !PushNotificationService.hasNotificationPermission(this@MainActivity) &&
                            !onboardingPreferences.hasAnsweredNotificationPriming.first()
                        ) {
                            showNotificationPriming = true
                        }
                    }

                    if (showNotificationPriming) {
                        val scope = rememberCoroutineScope()
                        // Answered either way, so the card does not return on the
                        // next launch. Persisted before the system dialog opens:
                        // the launcher callback does not fire if the process dies
                        // while the dialog is up, and re-priming someone who has
                        // already been asked is the failure worth avoiding.
                        val answer: (Boolean) -> Unit = { grantRequested ->
                            showNotificationPriming = false
                            scope.launch {
                                onboardingPreferences.setNotificationPrimingAnswered()
                            }
                            if (grantRequested) {
                                notificationPermission.launch(
                                    android.Manifest.permission.POST_NOTIFICATIONS
                                )
                            }
                        }
                        Dialog(onDismissRequest = { answer(false) }) {
                            PermissionPrimingCard(
                                icon = Icons.Default.Notifications,
                                title = "Never miss an event",
                                body = "Turn on notifications and we will remind you before " +
                                    "events you save, and tell you when something new lands " +
                                    "in Des Moines.",
                                primaryLabel = "Enable notifications",
                                onPrimary = { answer(true) },
                                onDismiss = { answer(false) },
                            )
                        }
                    }
                }

                // Root detection warning dialog (non-blocking)
                if (showRootWarning && !rootWarningDismissed) {
                    AlertDialog(
                        onDismissRequest = { rootWarningDismissed = true },
                        icon = {
                            Icon(
                                Icons.Default.Warning,
                                contentDescription = null,
                                tint = MaterialTheme.colorScheme.error,
                            )
                        },
                        title = { Text("Security Warning") },
                        text = {
                            Text(
                                "This device appears to be rooted. Your account data may be " +
                                "at increased risk. We recommend using an unmodified device " +
                                "for the best security."
                            )
                        },
                        confirmButton = {
                            TextButton(onClick = { rootWarningDismissed = true }) {
                                Text("I Understand")
                            }
                        },
                    )
                }

                // Present the prompt whenever the lock goes up, on cold start
                // and on every return from the background - keyed on the state so
                // it does not re-fire while the same lock is still standing after
                // a cancelled attempt.
                LaunchedEffect(isBiometricLocked) {
                    if (!isBiometricLocked) return@LaunchedEffect
                    // Signed out there is nothing to unlock: the lock comes down
                    // by itself once the stored session has been looked for.
                    authRepository.sessionStatus?.first { it !is SessionStatus.Initializing }
                    if (biometricLockController.isLocked.value) promptUnlock()
                }

                // Both hold the whole app, so they sit outside MainScreen: its
                // navigation, deep links and Back don't exist while they are up.
                val twoStepViewModel: TwoStepViewModel = hiltViewModel()
                val twoStep by twoStepViewModel.state.collectAsStateWithLifecycle()
                val finishSetupViewModel: FinishSetupViewModel = hiltViewModel()
                val finishSetup by finishSetupViewModel.state.collectAsStateWithLifecycle()

                // Biometric lock overlay. Drawn instead of the app, not over
                // it, so nothing behind it is composed or readable.
                if (isBiometricLocked) {
                    BiometricLockScreen(
                        onUnlock = { promptUnlock() },
                        onSignOut = {
                            lifecycleScope.launch {
                                // The lock comes down when the session is
                                // gone (onSessionStatus), not before.
                                authRepository.signOut(SignOutScope.LOCAL).onFailure { error ->
                                    biometricLockController.onUnlockFailed(
                                        AuthErrorMapper.message(error, AuthAction.SIGN_OUT),
                                    )
                                }
                            }
                        },
                        failureMessage = biometricFailure,
                    )
                } else if (twoStep.isOwed) {
                    TwoStepScreen(
                        state = twoStep,
                        onCodeChange = twoStepViewModel::setCode,
                        onSubmit = twoStepViewModel::submit,
                        onUseDifferentAccount = twoStepViewModel::useDifferentAccount,
                    )
                } else if (finishSetup.isNeeded) {
                    FinishSetupScreen(
                        state = finishSetup,
                        onContinue = finishSetupViewModel::finish,
                        onSignOut = finishSetupViewModel::signOut,
                    )
                } else if (!isCheckingOnboarding) {
                    if (showOnboarding) {
                        OnboardingScreen(
                            onComplete = {
                                lifecycleScope.launch {
                                    onboardingPreferences.setOnboardingCompleted()
                                }
                                showOnboarding = false
                            }
                        )
                    } else {
                        MainScreen(
                            networkMonitor = networkMonitor,
                            deepLinkHandler = deepLinkHandler,
                            shortcutDispatcher = shortcutDispatcher,
                            authCallbackNotices = authCallbackNotices,
                            passwordRecoveryGate = passwordRecoveryGate,
                            reminderSync = reminderSync,
                            widthSizeClass = windowSizeClass.widthSizeClass
                        )
                    }
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleDeepLinkIntent(intent)
    }

    /**
     * Present the unlock prompt and record the outcome.
     *
     * AC4: allowDeviceCredential means a user whose sensor has failed reaches
     * their PIN through the system prompt on API 30+ rather than being stuck.
     * On 28-29 that combination is illegal, so the message points at the escape
     * that does exist there.
     */
    private fun promptUnlock() {
        lifecycleScope.launch {
            val success = biometricAuthService.authenticate(
                activity = this@MainActivity,
                title = "Unlock Des Moines Insider",
                subtitle = "Use your fingerprint, face or device PIN to continue",
                allowDeviceCredential = true,
            )
            if (success) {
                biometricLockController.onUnlocked()
            } else {
                biometricLockController.onUnlockFailed(
                    "Could not verify it is you. Try again, or sign out and sign back in.",
                )
            }
        }
    }

    private fun handleDeepLinkIntent(intent: Intent) {
        // App Shortcut / Assistant deep links take priority (ANDP-015). Clear the
        // data once handled so it isn't re-applied on configuration change.
        if (shortcutDispatcher.handleIntent(intent)) {
            intent.data = null
            return
        }

        if (handleAuthCallback(intent)) return

        // Notification tap extras first, then URI deep link. Clear the data
        // once handled, as above, so nothing that re-reads this intent applies
        // the link twice.
        if (deepLinkHandler.handleIntent(intent)) {
            intent.data = null
        }
    }

    /**
     * AND-OVH-005. Auth-callback links used to be matched here and dropped, so
     * an email confirmation opened the app and stopped. The PKCE code is now
     * exchanged for a session, and MainScreen is told the outcome (Home plus a
     * snackbar, or a dialog for a refused link).
     *
     * The exchange deliberately does not go through supabase-kt's
     * `handleDeeplinks`: in 3.1.1 it launches `exchangeCodeForSession` on the
     * Auth plugin's scope, which has no exception handler, so an expired or
     * already-used code would crash the app instead of reaching the user.
     * [AuthCallbackNotices.exchange] makes the same call and catches the failure.
     *
     * The intent data is cleared afterwards so a rotation can't replay the
     * exchange with a code that has already been spent.
     */
    private fun handleAuthCallback(intent: Intent): Boolean {
        val callback = AuthCallbackRouter.classify(intent.data?.toString())
        if (callback == AuthCallback.NotAuth) return false
        intent.data = null

        // A reset link (AND-OVH-006) does not go to Home: once its session is
        // established MainScreen holds the user on SetNewPassword.
        val (code, onSuccess) = when (callback) {
            is AuthCallback.Error -> {
                authCallbackNotices.post(AuthCallbackNotices.Notice.Failed(callback.message))
                return true
            }
            is AuthCallback.Confirmation ->
                callback.code to AuthCallbackNotices.Notice.SignedIn(AuthCallbackNotices.CONFIRMED_MESSAGE)
            is AuthCallback.Recovery -> callback.code to AuthCallbackNotices.Notice.PasswordRecovery
            is AuthCallback.OAuth ->
                callback.code to AuthCallbackNotices.Notice.SignedIn(AuthCallbackNotices.OAUTH_SIGNED_IN_MESSAGE)
            AuthCallback.NotAuth -> return false
        }

        val client = SupabaseClientProvider.client
        when {
            client == null -> authCallbackNotices.post(
                AuthCallbackNotices.Notice.Failed(AuthCallbackNotices.NOT_CONFIGURED_MESSAGE),
            )
            code == null -> authCallbackNotices.post(
                AuthCallbackNotices.Notice.Failed(AuthCallbackNotices.MISSING_CODE_MESSAGE),
            )
            else -> authCallbackNotices.exchange(code, onSuccess) {
                client.auth.exchangeCodeForSession(it)
            }
        }
        return true
    }
}

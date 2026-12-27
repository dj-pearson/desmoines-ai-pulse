package com.desmoines.aipulse.ui.screens.profile

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Fingerprint
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.platform.LocalAutofillManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import com.desmoines.aipulse.ui.components.BrandPrimaryButton
import com.desmoines.aipulse.ui.components.account.InlineError
import com.desmoines.aipulse.ui.components.account.PasswordChecklist
import com.desmoines.aipulse.ui.components.account.PasswordField
import com.desmoines.aipulse.ui.screens.auth.OneTimeCodeField
import com.desmoines.aipulse.util.Config
import com.desmoines.aipulse.util.PasswordRules
import com.desmoines.aipulse.util.SafeLinkLauncher

/** Settings > Account security: how you sign in, your password, two-step, the app lock, other devices. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AccountSecurityScreen(
    state: AccountSecurityState,
    biometricAvailability: BiometricAvailability,
    isBiometricEnabled: Boolean,
    onToggleBiometric: (Boolean) -> Unit,
    onSendPasswordCode: () -> Unit,
    onCodeChange: (String) -> Unit,
    onNewPasswordChange: (String) -> Unit,
    onConfirmPasswordChange: (String) -> Unit,
    onChangePassword: () -> Unit,
    onCancelPasswordChange: () -> Unit,
    onRequestPasswordLink: () -> Unit,
    onSignOutOtherDevices: () -> Unit,
    onNavigateBack: () -> Unit,
) {
    val context = LocalContext.current
    var confirmSignOutOthers by rememberSaveable { mutableStateOf(false) }

    if (confirmSignOutOthers) {
        AlertDialog(
            onDismissRequest = { confirmSignOutOthers = false },
            title = { Text("Sign out other devices?") },
            text = { Text("Every other browser and app signed in to this account will have to sign in again. This one stays signed in.") },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmSignOutOthers = false
                        onSignOutOtherDevices()
                    },
                ) { Text("Sign out") }
            },
            dismissButton = {
                TextButton(onClick = { confirmSignOutOthers = false }) { Text("Cancel") }
            },
        )
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("Account security") },
                navigationIcon = {
                    IconButton(onClick = onNavigateBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back")
                    }
                },
            )
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(rememberScrollState()),
        ) {
            SectionHeader("Sign-in methods")
            Body(
                state.signInMethods.joinToString("\n", transform = ::providerName)
                    .ifEmpty { "Couldn't read how you sign in." },
            )
            if (state.email.isNotEmpty()) Body(state.email, secondary = true)
            Divider()

            SectionHeader("Password")
            PasswordSection(
                state = state,
                onSendPasswordCode = onSendPasswordCode,
                onCodeChange = onCodeChange,
                onNewPasswordChange = onNewPasswordChange,
                onConfirmPasswordChange = onConfirmPasswordChange,
                onChangePassword = onChangePassword,
                onCancelPasswordChange = onCancelPasswordChange,
                onRequestPasswordLink = onRequestPasswordLink,
            )
            Divider()

            SectionHeader("Two-step sign-in")
            Body(
                when {
                    state.isTwoStepOn -> "On. Signing in asks for a code from your authenticator app."
                    state.hasPassword -> "Off. Anyone with your password can sign in as you."
                    else -> "Off."
                },
            )
            TextButton(
                onClick = { SafeLinkLauncher.openUrl(context, "${Config.SITE_URL}/profile?tab=settings") },
                modifier = Modifier.padding(horizontal = 4.dp),
            ) { Text("Manage two-step on the website") }
            Divider()

            if (isBiometricEnabled || biometricAvailability != BiometricAvailability.UNAVAILABLE) {
                SectionHeader("This phone")
                val canToggle = isBiometricEnabled || biometricAvailability == BiometricAvailability.AVAILABLE
                SettingsToggleRow(
                    icon = Icons.Default.Fingerprint,
                    title = "Biometric unlock",
                    subtitle = if (canToggle) "Ask for your fingerprint or face each time the app opens"
                    else "Set up a fingerprint or face in Android settings",
                    checked = isBiometricEnabled,
                    enabled = canToggle,
                    onCheckedChange = onToggleBiometric,
                )
                Divider()
            }

            SectionHeader("Other devices")
            Body("Lost a phone, or signed in somewhere you shouldn't have? Sign every other device out.")
            OutlinedButton(
                onClick = { confirmSignOutOthers = true },
                enabled = !state.isSigningOutOthers,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
            ) {
                Text(if (state.isSigningOutOthers) "Signing out..." else "Sign out other devices")
            }
            state.othersNotice?.let { Notice(it) }
            state.othersError?.let { InlineError(it, modifier = Modifier.padding(horizontal = 16.dp)) }
            Spacer(modifier = Modifier.height(32.dp))
        }
    }
}

@Composable
private fun PasswordSection(
    state: AccountSecurityState,
    onSendPasswordCode: () -> Unit,
    onCodeChange: (String) -> Unit,
    onNewPasswordChange: (String) -> Unit,
    onConfirmPasswordChange: (String) -> Unit,
    onChangePassword: () -> Unit,
    onCancelPasswordChange: () -> Unit,
    onRequestPasswordLink: () -> Unit,
) {
    val autofillManager = LocalAutofillManager.current
    LaunchedEffect(state.passwordNotice) {
        if (state.passwordNotice == AccountSecurityViewModel.PASSWORD_CHANGED ||
            state.passwordNotice == AccountSecurityViewModel.PASSWORD_CHANGED_OTHERS_STAY
        ) {
            autofillManager?.commit()
        }
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        when {
            !state.hasPassword -> {
                Text(
                    "This account has no password. We can email you a link to set one, so you can sign in without Google or Apple.",
                    style = MaterialTheme.typography.bodyMedium,
                )
                OutlinedButton(onClick = onRequestPasswordLink, enabled = !state.isSendingCode && state.email.isNotEmpty()) {
                    Text(if (state.isSendingCode) "Sending..." else "Set a password")
                }
            }
            !state.isChangingPassword -> {
                Text(
                    "We email you a code first, so nobody holding your phone can change it.",
                    style = MaterialTheme.typography.bodyMedium,
                )
                OutlinedButton(onClick = onSendPasswordCode, enabled = !state.isSendingCode) {
                    Text(if (state.isSendingCode) "Sending..." else "Change password")
                }
            }
            else -> {
                OneTimeCodeField(
                    value = state.code,
                    onValueChange = onCodeChange,
                    enabled = !state.isSavingPassword,
                    isError = false,
                    imeAction = ImeAction.Next,
                )
                PasswordField(
                    value = state.newPassword,
                    onValueChange = onNewPasswordChange,
                    label = "New password",
                    contentType = ContentType.NewPassword,
                )
                PasswordChecklist(state.newPassword)
                PasswordField(
                    value = state.confirmPassword,
                    onValueChange = onConfirmPasswordChange,
                    label = "Confirm new password",
                    contentType = ContentType.NewPassword,
                    imeAction = ImeAction.Done,
                    keyboardActions = KeyboardActions(onDone = { onChangePassword() }),
                    supportingError = PasswordRules.MISMATCH_MESSAGE.takeIf {
                        state.confirmPassword.isNotEmpty() && state.confirmPassword != state.newPassword
                    },
                )
                BrandPrimaryButton(
                    onClick = onChangePassword,
                    modifier = Modifier.fillMaxWidth(),
                    enabled = !state.isSavingPassword &&
                        state.code.length == AccountSecurityViewModel.CODE_LENGTH &&
                        PasswordRules.problem(state.newPassword, state.confirmPassword) == null,
                    isLoading = state.isSavingPassword,
                    text = "Save new password",
                )
                TextButton(onClick = onSendPasswordCode, enabled = !state.isSendingCode && !state.isSavingPassword) {
                    Text(if (state.isSendingCode) "Sending..." else "Send a new code")
                }
                TextButton(onClick = onCancelPasswordChange, enabled = !state.isSavingPassword) { Text("Cancel") }
            }
        }
        state.passwordError?.let { InlineError(it) }
    }
    state.passwordNotice?.let { Notice(it) }
}

@Composable
private fun Body(text: String, secondary: Boolean = false) {
    Text(
        text = text,
        style = MaterialTheme.typography.bodyMedium,
        color = if (secondary) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface,
        modifier = Modifier.padding(horizontal = 16.dp, vertical = 2.dp),
    )
}

@Composable
private fun Notice(text: String) {
    Text(
        text = text,
        style = MaterialTheme.typography.bodyMedium,
        modifier = Modifier
            .padding(horizontal = 16.dp, vertical = 8.dp)
            .semantics { liveRegion = LiveRegionMode.Polite },
    )
}

@Composable
private fun Divider() {
    HorizontalDivider(modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 12.dp))
}

private fun providerName(provider: String): String = when (provider) {
    "email" -> "Email and password"
    "google" -> "Google"
    "apple" -> "Apple"
    else -> provider.replaceFirstChar { it.uppercase() }
}

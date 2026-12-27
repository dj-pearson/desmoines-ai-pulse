package com.desmoines.aipulse.ui.screens.auth

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.platform.LocalAutofillManager
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.desmoines.aipulse.ui.components.BrandPrimaryButton
import com.desmoines.aipulse.ui.components.account.InlineError
import com.desmoines.aipulse.ui.components.account.PasswordChecklist
import com.desmoines.aipulse.ui.components.account.PasswordField
import com.desmoines.aipulse.ui.theme.Dimens
import com.desmoines.aipulse.util.PasswordRules

/**
 * Choose a new password after opening a reset link (AND-OVH-006). Mirrors iOS
 * SetNewPasswordView, except that there is no "Not now": the story asks for the
 * user to stay here until the password is set or they sign out, so the screen
 * has no back arrow and swallows Back, as ForceUpdateScreen does.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SetNewPasswordScreen(
    onPasswordSet: () -> Unit,
    onSignedOut: () -> Unit,
    viewModel: SetNewPasswordViewModel = hiltViewModel(),
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val focusManager = LocalFocusManager.current

    val password by viewModel.password.collectAsStateWithLifecycle()
    val confirmation by viewModel.confirmation.collectAsStateWithLifecycle()
    val autofillManager = LocalAutofillManager.current

    BackHandler(enabled = true) { /* intentionally no-op: set a password or sign out */ }

    LaunchedEffect(state.exit) {
        when (state.exit) {
            SetNewPasswordViewModel.Exit.PASSWORD_SET -> {
                autofillManager?.commit()
                onPasswordSet()
            }
            SetNewPasswordViewModel.Exit.SIGNED_OUT -> onSignedOut()
            null -> Unit
        }
    }

    val save = {
        focusManager.clearFocus()
        viewModel.save()
    }

    Scaffold(
        topBar = { TopAppBar(title = { Text("Reset password") }) },
    ) { paddingValues ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(paddingValues)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = Dimens.SpacingLg),
            verticalArrangement = Arrangement.spacedBy(Dimens.SpacingMd),
        ) {
            Text(
                text = "Choose a new password",
                style = MaterialTheme.typography.headlineSmall,
                fontWeight = FontWeight.Bold,
            )
            Text(
                text = "You're signed in from your reset link. Set a new password to " +
                    "finish, or sign out.",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )

            PasswordField(
                value = password,
                onValueChange = viewModel::setPassword,
                label = "New password",
                contentType = ContentType.NewPassword,
                keyboardActions = KeyboardActions(onNext = { focusManager.moveFocus(FocusDirection.Next) }),
            )
            PasswordChecklist(password)
            PasswordField(
                value = confirmation,
                onValueChange = viewModel::setConfirmation,
                label = "Confirm new password",
                contentType = ContentType.NewPassword,
                imeAction = ImeAction.Done,
                keyboardActions = KeyboardActions(onDone = { save() }),
                supportingError = PasswordRules.MISMATCH_MESSAGE
                    .takeIf { confirmation.isNotEmpty() && confirmation != password },
            )

            state.errorMessage?.let { InlineError(it) }

            Spacer(modifier = Modifier.height(Dimens.SpacingSm))

            BrandPrimaryButton(
                onClick = save,
                isLoading = state.isSaving,
                enabled = !state.isSaving && PasswordRules.problem(password, confirmation) == null,
                text = "Save password",
            )

            TextButton(
                onClick = { viewModel.signOut() },
                enabled = !state.isSaving,
                modifier = Modifier.align(Alignment.CenterHorizontally),
            ) {
                Text("Sign out")
            }
        }
    }
}

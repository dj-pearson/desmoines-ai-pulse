package com.desmoines.aipulse.ui.screens.auth

import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.semantics.contentType
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import com.desmoines.aipulse.ui.components.BrandPrimaryButton
import com.desmoines.aipulse.ui.components.account.FillOrScrollColumn
import com.desmoines.aipulse.ui.components.account.InlineError
import com.desmoines.aipulse.ui.theme.Dimens

/** Asks for the authenticator code. Drawn instead of the app, so Back leaves the app rather than the prompt. */
@Composable
fun TwoStepScreen(
    state: TwoStepState,
    onCodeChange: (String) -> Unit,
    onSubmit: () -> Unit,
    onUseDifferentAccount: () -> Unit,
) {
    Scaffold { padding ->
        FillOrScrollColumn(modifier = Modifier.padding(padding)) {
            Text(
                text = "Enter your code",
                style = MaterialTheme.typography.headlineSmall,
                textAlign = TextAlign.Center,
                modifier = Modifier.semantics { heading() },
            )
            Spacer(modifier = Modifier.height(Dimens.SpacingSm))
            Text(
                text = "Two-step sign-in is on for this account. Enter the six-digit code from your authenticator app.",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center,
            )
            Spacer(modifier = Modifier.height(Dimens.SpacingLg))
            OneTimeCodeField(
                value = state.code,
                onValueChange = onCodeChange,
                enabled = !state.isVerifying,
                isError = state.errorMessage != null,
                onDone = onSubmit,
            )
            state.errorMessage?.let {
                Spacer(modifier = Modifier.height(Dimens.SpacingSm))
                InlineError(it)
            }
            Spacer(modifier = Modifier.height(Dimens.SpacingLg))
            BrandPrimaryButton(
                onClick = onSubmit,
                modifier = Modifier.fillMaxWidth(),
                enabled = !state.isVerifying && state.code.length == TwoStepViewModel.CODE_LENGTH,
                isLoading = state.isVerifying,
                text = "Continue",
            )
            Spacer(modifier = Modifier.height(Dimens.SpacingSm))
            TextButton(onClick = onUseDifferentAccount) { Text("Use a different account") }
        }
    }
}

/** A six-digit code: number pad, and the hint that lets the keyboard offer a code from an email or message. */
@Composable
internal fun OneTimeCodeField(
    value: String,
    onValueChange: (String) -> Unit,
    enabled: Boolean,
    isError: Boolean,
    imeAction: ImeAction = ImeAction.Done,
    onDone: () -> Unit = {},
) {
    OutlinedTextField(
        value = value,
        onValueChange = onValueChange,
        label = { Text("Six-digit code") },
        singleLine = true,
        enabled = enabled,
        isError = isError,
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword, imeAction = imeAction),
        keyboardActions = KeyboardActions(onDone = { onDone() }),
        modifier = Modifier
            .fillMaxWidth()
            .semantics { contentType = ContentType.SmsOtpCode },
    )
}

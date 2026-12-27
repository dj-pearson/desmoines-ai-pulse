package com.desmoines.aipulse.ui.screens.auth

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import com.desmoines.aipulse.ui.components.BrandPrimaryButton
import com.desmoines.aipulse.ui.components.WebViewScreen
import com.desmoines.aipulse.ui.components.account.ConsentCheckbox
import com.desmoines.aipulse.ui.components.account.InlineError
import com.desmoines.aipulse.ui.theme.Dimens

/** The one-time age and terms screen after a Google or Apple sign-in. Same choices as the web's callback page. */
@Composable
fun FinishSetupScreen(
    state: FinishSetupState,
    onContinue: (isAtLeast13: Boolean, acceptsTerms: Boolean, marketingEmail: Boolean, personalization: Boolean) -> Unit,
    onSignOut: () -> Unit,
) {
    var isAtLeast13 by rememberSaveable { mutableStateOf(false) }
    var acceptsTerms by rememberSaveable { mutableStateOf(false) }
    var marketingEmail by rememberSaveable { mutableStateOf(false) }
    var personalization by rememberSaveable { mutableStateOf(false) }

    // There is no navigation under this screen, so it shows the policies itself.
    var openPolicy by rememberSaveable { mutableStateOf<String?>(null) }
    openPolicy?.let { url ->
        BackHandler { openPolicy = null }
        WebViewScreen(url = url, onNavigateBack = { openPolicy = null })
        return
    }

    Scaffold { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(rememberScrollState())
                .padding(Dimens.SpacingXl),
            verticalArrangement = Arrangement.spacedBy(Dimens.SpacingMd),
        ) {
            Text(
                text = "Finish setting up",
                style = MaterialTheme.typography.headlineSmall,
                modifier = Modifier.semantics { heading() },
            )
            Text(
                text = "Google and Apple don't pass these along, so we ask once.",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            TermsAndAgeFields(
                isAtLeast13 = isAtLeast13,
                onAtLeast13Change = { isAtLeast13 = it },
                acceptsTerms = acceptsTerms,
                onAcceptsTermsChange = { acceptsTerms = it },
                showErrors = state.showErrors,
                ageError = "You need to be 13 or older to use Des Moines Insider.",
                termsError = "Agree to the terms to continue.",
                onOpenLink = { openPolicy = it },
            )
            Text(
                text = "Optional, and off unless you tick them",
                style = MaterialTheme.typography.titleSmall,
            )
            ConsentCheckbox(
                checked = marketingEmail,
                onCheckedChange = { marketingEmail = it },
                label = "Email me about Des Moines events and offers",
            )
            ConsentCheckbox(
                checked = personalization,
                onCheckedChange = { personalization = it },
                label = "Use what I save and view to suggest events",
            )
            state.errorMessage?.let { InlineError(it) }
            BrandPrimaryButton(
                onClick = { onContinue(isAtLeast13, acceptsTerms, marketingEmail, personalization) },
                modifier = Modifier.fillMaxWidth(),
                enabled = !state.isSaving,
                isLoading = state.isSaving,
                text = "Continue",
            )
            TextButton(onClick = onSignOut, modifier = Modifier.fillMaxWidth()) {
                Text("Not now, sign me out")
            }
        }
    }
}

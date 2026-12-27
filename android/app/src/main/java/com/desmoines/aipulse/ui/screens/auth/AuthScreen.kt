package com.desmoines.aipulse.ui.screens.auth

import com.desmoines.aipulse.util.AppLogger
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import android.app.Activity
import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Email
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Tab
import androidx.compose.material3.TabRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import com.desmoines.aipulse.ui.components.BrandPrimaryButton
import com.desmoines.aipulse.ui.components.account.ConsentCheckbox
import com.desmoines.aipulse.ui.components.account.InlineError
import com.desmoines.aipulse.ui.components.account.InterestChips
import com.desmoines.aipulse.ui.components.account.PasswordChecklist
import com.desmoines.aipulse.ui.components.account.PasswordField
import com.desmoines.aipulse.util.PasswordRules
import com.desmoines.aipulse.util.PolicyVersions
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.platform.LocalAutofillManager
import androidx.compose.ui.semantics.contentType
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.credentials.CredentialManager
import androidx.credentials.GetCredentialRequest
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.exceptions.NoCredentialException
import androidx.hilt.navigation.compose.hiltViewModel
import com.desmoines.aipulse.ui.theme.Dimens
import com.desmoines.aipulse.util.AuthErrorMapper
import com.desmoines.aipulse.R
import com.desmoines.aipulse.util.Config
import com.desmoines.aipulse.util.GOOGLE_SIGN_IN_FAILED_MESSAGE
import com.desmoines.aipulse.util.googleSignInErrorMessage
import com.desmoines.aipulse.util.isGoogleSignInConfigured
import com.google.android.libraries.identity.googleid.GetGoogleIdOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import kotlinx.coroutines.launch

/**
 * Authentication screen with Sign In / Sign Up tabs and Google Sign-In.
 * Mirrors iOS AuthView.swift layout and behavior.
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun AuthScreen(
    onNavigateBack: () -> Unit,
    onOpenLink: (url: String) -> Unit,
    viewModel: AuthViewModel = hiltViewModel(),
) {
    val isAuthenticated by viewModel.isAuthenticated.collectAsStateWithLifecycle()
    val isSigningIn by viewModel.isSigningIn.collectAsStateWithLifecycle()
    val isSigningUp by viewModel.isSigningUp.collectAsStateWithLifecycle()
    val errorMessage by viewModel.errorMessage.collectAsStateWithLifecycle()
    val pendingConfirmationEmail by viewModel.pendingConfirmationEmail.collectAsStateWithLifecycle()
    val lockoutSeconds by viewModel.lockoutSecondsRemaining.collectAsStateWithLifecycle()
    val lockoutNotice by viewModel.lockoutNotice.collectAsStateWithLifecycle()
    val recoveryAction by viewModel.recoveryAction.collectAsStateWithLifecycle()

    val password by viewModel.password.collectAsStateWithLifecycle()
    val confirmPassword by viewModel.confirmPassword.collectAsStateWithLifecycle()
    val showConsentErrors by viewModel.showConsentErrors.collectAsStateWithLifecycle()
    val resetRequestedFor by viewModel.resetRequestedFor.collectAsStateWithLifecycle()
    val resendSeconds by viewModel.resendSecondsRemaining.collectAsStateWithLifecycle()
    val resendNotice by viewModel.resendNotice.collectAsStateWithLifecycle()

    val autofillManager = LocalAutofillManager.current
    val focusManager = LocalFocusManager.current

    // Tab state: 0 = Sign In, 1 = Sign Up
    var selectedTab by rememberSaveable { mutableIntStateOf(0) }
    val isSignUpMode = selectedTab == 1

    // Form fields
    var email by rememberSaveable { mutableStateOf("") }
    var firstName by rememberSaveable { mutableStateOf("") }
    var lastName by rememberSaveable { mutableStateOf("") }
    var selectedInterests by rememberSaveable { mutableStateOf(listOf<String>()) }
    var isAtLeast13 by rememberSaveable { mutableStateOf(false) }
    var acceptsTerms by rememberSaveable { mutableStateOf(false) }
    var marketingEmail by rememberSaveable { mutableStateOf(false) }

    val selectTab = { tab: Int ->
        selectedTab = tab
        viewModel.onFormChanged()
    }

    // Navigate back on successful auth
    LaunchedEffect(isAuthenticated) {
        if (isAuthenticated) {
            // Lets the password manager offer to save what was just used.
            autofillManager?.commit()
            onNavigateBack()
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { },
                navigationIcon = {
                    IconButton(onClick = onNavigateBack) {
                        Icon(
                            Icons.AutoMirrored.Filled.ArrowBack,
                            contentDescription = "Go back",
                        )
                    }
                },
            )
        },
    ) { paddingValues ->
        // The account exists and waits on the emailed link; the form is done.
        val pendingEmail = pendingConfirmationEmail
        if (pendingEmail != null) {
            ConfirmationPendingContent(
                email = pendingEmail,
                resendSeconds = resendSeconds,
                notice = resendNotice,
                errorMessage = errorMessage,
                onResend = { viewModel.resendVerification(pendingEmail) },
                onBackToSignIn = {
                    viewModel.dismissConfirmationPending()
                    selectedTab = 0
                },
                modifier = Modifier.padding(paddingValues),
            )
            return@Scaffold
        }

        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(paddingValues)
                .verticalScroll(rememberScrollState()),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            // Header
            Text(
                text = if (isSignUpMode) "Create your account" else "Welcome back",
                style = MaterialTheme.typography.headlineSmall,
                fontWeight = FontWeight.Bold,
                textAlign = TextAlign.Center,
            )
            Spacer(modifier = Modifier.height(Dimens.SpacingXs))
            Text(
                text = if (isSignUpMode) "Sign up to save favorites and more"
                else "Sign in to your Des Moines Insider account",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center,
            )

            Spacer(modifier = Modifier.height(Dimens.SpacingXl))

            // Tab Row (Sign In / Sign Up)
            TabRow(
                selectedTabIndex = selectedTab,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Dimens.SpacingLg),
            ) {
                Tab(
                    selected = selectedTab == 0,
                    onClick = { selectTab(0) },
                    text = { Text("Sign In") },
                )
                Tab(
                    selected = selectedTab == 1,
                    onClick = { selectTab(1) },
                    text = { Text("Sign Up") },
                )
            }

            Spacer(modifier = Modifier.height(Dimens.SpacingXl))

            // Form
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Dimens.SpacingLg)
                    .animateContentSize(),
                verticalArrangement = Arrangement.spacedBy(Dimens.SpacingMd),
            ) {
                // Name fields (sign up only)
                if (isSignUpMode) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(Dimens.SpacingMd),
                    ) {
                        OutlinedTextField(
                            value = firstName,
                            onValueChange = { firstName = it; viewModel.onFormChanged() },
                            label = { Text("First Name") },
                            singleLine = true,
                            keyboardOptions = KeyboardOptions(
                                imeAction = ImeAction.Next,
                            ),
                            keyboardActions = KeyboardActions(
                                onNext = { focusManager.moveFocus(FocusDirection.Next) },
                            ),
                            shape = RoundedCornerShape(Dimens.CardCornerRadius),
                            modifier = Modifier
                                .weight(1f)
                                .semantics { contentType = ContentType.PersonFirstName },
                        )
                        OutlinedTextField(
                            value = lastName,
                            onValueChange = { lastName = it; viewModel.onFormChanged() },
                            label = { Text("Last Name") },
                            singleLine = true,
                            keyboardOptions = KeyboardOptions(
                                imeAction = ImeAction.Next,
                            ),
                            keyboardActions = KeyboardActions(
                                onNext = { focusManager.moveFocus(FocusDirection.Next) },
                            ),
                            shape = RoundedCornerShape(Dimens.CardCornerRadius),
                            modifier = Modifier
                                .weight(1f)
                                .semantics { contentType = ContentType.PersonLastName },
                        )
                    }
                }

                // Email field
                OutlinedTextField(
                    value = email,
                    onValueChange = { email = it; viewModel.onFormChanged() },
                    label = { Text("Email") },
                    singleLine = true,
                    isError = email.isNotEmpty() && !viewModel.isEmailValid(email.trim()),
                    supportingText = if (email.isNotEmpty() && !viewModel.isEmailValid(email.trim())) {
                        { Text("Please enter a valid email address") }
                    } else null,
                    keyboardOptions = KeyboardOptions(
                        keyboardType = KeyboardType.Email,
                        imeAction = ImeAction.Next,
                    ),
                    keyboardActions = KeyboardActions(
                        onNext = { focusManager.moveFocus(FocusDirection.Next) },
                    ),
                    shape = RoundedCornerShape(Dimens.CardCornerRadius),
                    modifier = Modifier
                        .fillMaxWidth()
                        .semantics { contentType = ContentType.Username + ContentType.EmailAddress },
                )

                PasswordField(
                    value = password,
                    onValueChange = viewModel::setPassword,
                    label = "Password",
                    contentType = if (isSignUpMode) ContentType.NewPassword else ContentType.Password,
                    imeAction = if (isSignUpMode) ImeAction.Next else ImeAction.Done,
                    keyboardActions = KeyboardActions(
                        onNext = { focusManager.moveFocus(FocusDirection.Next) },
                        onDone = {
                            focusManager.clearFocus()
                            viewModel.signIn(email, password)
                        },
                    ),
                )

                if (isSignUpMode) {
                    PasswordChecklist(password)

                    PasswordField(
                        value = confirmPassword,
                        onValueChange = viewModel::setConfirmPassword,
                        label = "Confirm password",
                        contentType = ContentType.NewPassword,
                        imeAction = ImeAction.Done,
                        keyboardActions = KeyboardActions(onDone = { focusManager.clearFocus() }),
                        supportingError = PasswordRules.MISMATCH_MESSAGE
                            .takeIf { confirmPassword.isNotEmpty() && confirmPassword != password },
                    )

                    Text(
                        text = "What interests you?",
                        style = MaterialTheme.typography.bodyMedium,
                        fontWeight = FontWeight.Medium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    InterestChips(
                        selected = selectedInterests,
                        onToggle = { id ->
                            selectedInterests =
                                if (id in selectedInterests) selectedInterests - id else selectedInterests + id
                        },
                    )

                    TermsAndAgeFields(
                        isAtLeast13 = isAtLeast13,
                        onAtLeast13Change = { isAtLeast13 = it },
                        acceptsTerms = acceptsTerms,
                        onAcceptsTermsChange = { acceptsTerms = it },
                        showErrors = showConsentErrors,
                        ageError = AGE_ERROR,
                        termsError = TERMS_ERROR,
                        onOpenLink = onOpenLink,
                    )
                    ConsentCheckbox(
                        checked = marketingEmail,
                        onCheckedChange = { marketingEmail = it },
                        label = "Email me about Des Moines events and offers (optional)",
                    )
                }

                // The countdown is on screen but not in the live region, which
                // speaks once when the lockout starts and once when it ends.
                lockoutNotice?.let { notice ->
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(Dimens.SpacingSm),
                    ) {
                        val isLocked = lockoutSeconds > 0
                        val color = if (isLocked) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface
                        if (isLocked) {
                            Icon(
                                Icons.Filled.Lock,
                                contentDescription = null,
                                tint = color,
                                modifier = Modifier.size(Dimens.IconSizeSmall),
                            )
                        }
                        Text(
                            text = notice,
                            style = MaterialTheme.typography.bodySmall,
                            fontWeight = FontWeight.Medium,
                            color = color,
                            modifier = Modifier
                                .weight(1f)
                                .semantics { liveRegion = LiveRegionMode.Polite },
                        )
                        if (isLocked) {
                            Text(
                                text = "${lockoutSeconds}s left",
                                style = MaterialTheme.typography.bodySmall,
                                fontWeight = FontWeight.Medium,
                                color = color,
                                modifier = Modifier.semantics { contentDescription = "$lockoutSeconds seconds left" },
                            )
                        }
                    }
                }

                // Stays until the form changes, so there is time to read it and
                // to use the button under it.
                errorMessage?.let { InlineError(it) }
                if (errorMessage != null && recoveryAction == AuthErrorMapper.RecoveryAction.FORGOT_PASSWORD) {
                    TextButton(
                        onClick = { viewModel.resetPassword(email) },
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text("Reset password")
                    }
                }
                resetRequestedFor?.let { address ->
                    Text(
                        text = "If there's an account for $address, a reset link is on its way.",
                        style = MaterialTheme.typography.bodyMedium,
                        modifier = Modifier
                            .fillMaxWidth()
                            .semantics { liveRegion = LiveRegionMode.Polite },
                    )
                }
            }

            Spacer(modifier = Modifier.height(Dimens.SpacingXl))

            // Primary action button (migrated to brand button system)
            BrandPrimaryButton(
                onClick = {
                    focusManager.clearFocus()
                    if (isSignUpMode) {
                        viewModel.signUp(
                            SignUpForm(
                                email = email,
                                password = password,
                                confirmPassword = confirmPassword,
                                firstName = firstName,
                                lastName = lastName,
                                interests = selectedInterests.toSet(),
                                isAtLeast13 = isAtLeast13,
                                acceptsTerms = acceptsTerms,
                                marketingEmail = marketingEmail,
                            )
                        )
                    } else {
                        viewModel.signIn(email, password)
                    }
                },
                modifier = Modifier.padding(horizontal = Dimens.SpacingLg),
                enabled = lockoutSeconds <= 0 &&
                    (!isSignUpMode || PasswordRules.problem(password, confirmPassword) == null),
                isLoading = isSigningIn || isSigningUp,
                text = if (isSignUpMode) "Create Account" else "Sign In",
            )

            // Forgot password (sign in only)
            if (!isSignUpMode) {
                TextButton(
                    onClick = { viewModel.resetPassword(email) },
                ) {
                    Text("Forgot Password?")
                }
            }

            // Social sign-in. Apple is always offered (XPLAT-012): it runs
            // through the browser on the project's own Supabase Apple config,
            // the one web uses, so there is no per-build id to be missing.
            // Google only when the build carries a real web client id; without
            // one every tap fails, so it is left out rather than shown dead.
            val socialEnabled = !isSigningIn && !isSigningUp && lockoutSeconds <= 0

            Spacer(modifier = Modifier.height(Dimens.SpacingLg))

            // Divider with "or"
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Dimens.SpacingLg),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                HorizontalDivider(modifier = Modifier.weight(1f))
                Text(
                    text = "or",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(horizontal = Dimens.SpacingMd),
                )
                HorizontalDivider(modifier = Modifier.weight(1f))
            }

            Spacer(modifier = Modifier.height(Dimens.SpacingLg))

            AppleSignInButton(
                onClick = { viewModel.signInWithApple() },
                enabled = socialEnabled,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Dimens.SpacingLg),
            )

            if (isGoogleSignInConfigured(Config.GOOGLE_WEB_CLIENT_ID)) {
                Spacer(modifier = Modifier.height(Dimens.SpacingMd))

                GoogleSignInButton(
                    onIdToken = { idToken -> viewModel.signInWithGoogle(idToken) },
                    onError = { message -> viewModel.onGoogleSignInFailed(message) },
                    enabled = socialEnabled,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = Dimens.SpacingLg),
                )
            }

            Spacer(modifier = Modifier.height(Dimens.SpacingXxxl))
        }
    }
}

// MARK: - Confirmation Pending

/**
 * Shown when sign-up created the account but returned no session: the user
 * has to open the link before they can sign in. Resend asks GoTrue for the
 * signup mail again.
 */
@Composable
private fun ConfirmationPendingContent(
    email: String,
    resendSeconds: Int,
    notice: String?,
    errorMessage: String?,
    onResend: () -> Unit,
    onBackToSignIn: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier = modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = Dimens.SpacingLg),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Spacer(modifier = Modifier.height(Dimens.SpacingXxxl))
        Icon(
            Icons.Filled.Email,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.primary,
            modifier = Modifier.size(48.dp),
        )
        Spacer(modifier = Modifier.height(Dimens.SpacingLg))
        Text(
            text = "Check your email to confirm your account",
            style = MaterialTheme.typography.headlineSmall,
            fontWeight = FontWeight.Bold,
            textAlign = TextAlign.Center,
            modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
        )
        Spacer(modifier = Modifier.height(Dimens.SpacingSm))
        Text(
            text = "Open the confirmation link we sent to $email, then come back and sign in. " +
                "Check your spam folder if it isn't in your inbox.",
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
        )
        Spacer(modifier = Modifier.height(Dimens.SpacingXl))
        OutlinedButton(
            onClick = onResend,
            enabled = resendSeconds <= 0,
            modifier = Modifier.fillMaxWidth(),
        ) {
            Text(
                if (resendSeconds > 0) "Send another link in ${resendSeconds}s"
                else "Send another link"
            )
        }
        when {
            errorMessage != null -> InlineError(errorMessage)
            notice != null -> Text(
                text = notice,
                style = MaterialTheme.typography.bodyMedium,
                textAlign = TextAlign.Center,
                modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            )
        }
        TextButton(onClick = onBackToSignIn) {
            Text("Back to sign in")
        }
    }
}

// MARK: - Terms and Age

private const val AGE_ERROR =
    "You need to be 13 or older to have an account. If you're a parent setting one up for a child, " +
        "email privacy@desmoinesinsider.com."
private const val TERMS_ERROR = "Tick this to create an account."

/**
 * The two required boxes, shared by email sign-up and the one-time screen after
 * a Google or Apple sign-in. The policies open from their own buttons: a link
 * inside the label would sit inside the checkbox's tap target.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun TermsAndAgeFields(
    isAtLeast13: Boolean,
    onAtLeast13Change: (Boolean) -> Unit,
    acceptsTerms: Boolean,
    onAcceptsTermsChange: (Boolean) -> Unit,
    showErrors: Boolean,
    ageError: String,
    termsError: String,
    onOpenLink: (url: String) -> Unit,
) {
    Column(modifier = Modifier.fillMaxWidth()) {
        ConsentCheckbox(
            checked = isAtLeast13,
            onCheckedChange = onAtLeast13Change,
            label = "I'm 13 or older",
            errorText = ageError.takeIf { showErrors && !isAtLeast13 },
        )
        ConsentCheckbox(
            checked = acceptsTerms,
            onCheckedChange = onAcceptsTermsChange,
            label = "I agree to the Terms of Service and Privacy Policy",
            errorText = termsError.takeIf { showErrors && !acceptsTerms },
        )
        FlowRow(horizontalArrangement = Arrangement.spacedBy(Dimens.SpacingSm)) {
            TextButton(onClick = { onOpenLink(PolicyVersions.termsUrl) }) {
                Text("Read the Terms")
            }
            TextButton(onClick = { onOpenLink(PolicyVersions.privacyUrl) }) {
                Text("Read the Privacy Policy")
            }
        }
    }
}

// MARK: - Apple Sign-In Button

/**
 * Apple's black style (Human Interface Guidelines, Sign in with Apple): white
 * logo and label on black, same height and corner radius as the Google
 * button beside it so neither reads as the preferred option.
 */
@Composable
private fun AppleSignInButton(
    onClick: () -> Unit,
    enabled: Boolean,
    modifier: Modifier = Modifier,
) {
    Button(
        onClick = onClick,
        enabled = enabled,
        modifier = modifier.height(Dimens.ButtonHeight),
        shape = RoundedCornerShape(Dimens.CardCornerRadius),
        colors = ButtonDefaults.buttonColors(
            containerColor = Color.Black,
            contentColor = Color.White,
        ),
    ) {
        // Decorative: the button's text already says "Apple".
        Icon(
            painter = painterResource(id = R.drawable.ic_apple_logo),
            contentDescription = null,
            modifier = Modifier.size(20.dp),
        )
        Spacer(modifier = Modifier.width(Dimens.SpacingSm))
        Text(
            text = "Continue with Apple",
            style = MaterialTheme.typography.labelLarge,
            fontWeight = FontWeight.Medium,
        )
    }
}

// MARK: - Google Sign-In Button

@Composable
private fun GoogleSignInButton(
    onIdToken: (String) -> Unit,
    onError: (String) -> Unit,
    enabled: Boolean,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    OutlinedButton(
        onClick = {
            val credentialManager = CredentialManager.create(context)
            val googleIdOption = GetGoogleIdOption.Builder()
                .setFilterByAuthorizedAccounts(false)
                .setServerClientId(Config.GOOGLE_WEB_CLIENT_ID)
                .build()
            val request = GetCredentialRequest.Builder()
                .addCredentialOption(googleIdOption)
                .build()

            val activity = context as? Activity ?: run {
                onError(GOOGLE_SIGN_IN_FAILED_MESSAGE)
                return@OutlinedButton
            }
            scope.launch {
                try {
                    val result = credentialManager.getCredential(activity, request)
                    val googleIdTokenCredential = GoogleIdTokenCredential.createFrom(result.credential.data)
                    onIdToken(googleIdTokenCredential.idToken)
                } catch (_: GetCredentialCancellationException) {
                    // User dismissed the sheet; nothing to show.
                } catch (e: NoCredentialException) {
                    AppLogger.auth.error("Google Sign-In: no credential", e)
                    googleSignInErrorMessage(e)?.let(onError)
                } catch (e: GetCredentialException) {
                    AppLogger.auth.error("Google Sign-In failed", e)
                    googleSignInErrorMessage(e)?.let(onError)
                } catch (e: Exception) {
                    // Includes GoogleIdTokenParsingException from createFrom.
                    AppLogger.auth.error("Google Sign-In failed", e)
                    googleSignInErrorMessage(e)?.let(onError)
                }
            }
        },
        enabled = enabled,
        modifier = modifier.height(Dimens.ButtonHeight),
        shape = RoundedCornerShape(Dimens.CardCornerRadius),
        colors = ButtonDefaults.outlinedButtonColors(
            contentColor = MaterialTheme.colorScheme.onSurface,
        ),
    ) {
        // Decorative: the button's text already says "Google".
        Image(
            painter = painterResource(id = R.drawable.ic_google_logo),
            contentDescription = null,
            modifier = Modifier
                .size(20.dp)
                .alpha(if (enabled) 1f else 0.38f),
        )
        Spacer(modifier = Modifier.width(Dimens.SpacingSm))
        Text(
            text = "Continue with Google",
            style = MaterialTheme.typography.labelLarge,
            fontWeight = FontWeight.Medium,
        )
    }
}

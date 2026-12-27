package com.desmoines.aipulse.ui.screens.profile

import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.BugReport
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Description
import androidx.compose.material.icons.filled.Download
import androidx.compose.material.icons.filled.Email
import androidx.compose.material.icons.filled.Forum
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Language
import androidx.compose.material.icons.filled.Notifications
import androidx.compose.material.icons.filled.PrivacyTip
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Security
import androidx.compose.material.icons.filled.ManageAccounts
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.filled.StarRate
import androidx.compose.material.icons.filled.Tune
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.desmoines.aipulse.BuildConfig
import com.desmoines.aipulse.data.model.SubscriptionTier
import com.desmoines.aipulse.util.Config
import com.desmoines.aipulse.util.SafeLinkLauncher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Settings screen matching iOS SettingsView.swift.
 * Account management, notifications, about, and debug sections.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SettingsScreen(
    isAuthenticated: Boolean = false,
    currentTier: SubscriptionTier = SubscriptionTier.FREE,
    /** Play's page for the user's Google Play subscription; null hides the row. */
    manageSubscriptionUrl: String? = null,
    isDeleting: Boolean = false,
    showDeleteConfirmation: Boolean = false,
    deletionFailure: AccountDeletionFailure? = null,
    onDismissDeletionFailure: () -> Unit = {},
    errorMessage: String? = null,
    storeSubscriptionNotice: StoreSubscriptionNotice? = null,
    onAcknowledgeStoreSubscriptionNotice: () -> Unit = {},
    // Data export (XPLAT-007)
    isExporting: Boolean = false,
    pendingExport: PendingDataExport? = null,
    exportNotice: String? = null,
    onExportData: () -> Unit = {},
    onExportPickerShown: () -> Unit = {},
    onExportFinished: (DataExportSaveResult) -> Unit = {},
    onDismissExportNotice: () -> Unit = {},
    // Consent / Privacy
    locationConsent: Boolean = false,
    emailPreferences: EmailPreferencesState = EmailPreferencesState(),
    analyticsConsent: Boolean = false,
    personalization: PreferenceSwitch = PreferenceSwitch(),
    onToggleLocationConsent: (Boolean) -> Unit = {},
    onToggleWeeklyEmail: (Boolean) -> Unit = {},
    onRetryWeeklyEmail: () -> Unit = {},
    onToggleAccountEmail: (Boolean) -> Unit = {},
    onRetryAccountEmail: () -> Unit = {},
    onTogglePersonalization: (Boolean) -> Unit = {},
    onRetryPersonalization: () -> Unit = {},
    onToggleAnalyticsConsent: (Boolean) -> Unit = {},
    /** Whether this backend can say what shapes For You (TasteSignalsState.showsLink). */
    showTasteSignals: Boolean = false,
    onNavigateToTasteSignals: () -> Unit = {},
    onNavigateToAccountSecurity: () -> Unit = {},
    onNavigateToSupportRequests: () -> Unit = {},
    // Navigation
    onNavigateBack: () -> Unit = {},
    onNavigateToSubscription: () -> Unit = {},
    onNavigateToWebView: (String) -> Unit = {},
    onRestorePurchases: () -> Unit = {},
    onRequestDelete: () -> Unit = {},
    onConfirmDelete: () -> Unit = {},
    onDismissDelete: () -> Unit = {},
    onClearError: () -> Unit = {},
    onResetOnboarding: () -> Unit = {},
) {
    val context = LocalContext.current
    val appVersion = "${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})"
    val scope = rememberCoroutineScope()

    // The system file picker (Storage Access Framework): the user chooses where
    // their data goes, and the app needs no storage permission to write it.
    val exportLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.CreateDocument(DataExportResponse.MIME_TYPE)
    ) { uri ->
        val export = pendingExport
        if (uri == null || export == null) {
            onExportFinished(DataExportSaveResult.CANCELLED)
        } else {
            scope.launch {
                val saved = withContext(Dispatchers.IO) { writeDataExport(context, uri, export.json) }
                onExportFinished(if (saved) DataExportSaveResult.SAVED else DataExportSaveResult.FAILED)
            }
        }
    }

    LaunchedEffect(pendingExport) {
        val export = pendingExport
        if (export != null && !export.pickerShown) {
            onExportPickerShown()
            exportLauncher.launch(export.fileName)
        }
    }

    // No app on this device can send mail.
    var showSupportFallback by rememberSaveable { mutableStateOf(false) }
    if (showSupportFallback) {
        SupportFallbackDialog(
            onOpenContactForm = {
                showSupportFallback = false
                onNavigateToWebView("${Config.SITE_URL}/contact")
            },
            onDismiss = { showSupportFallback = false },
        )
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("Settings") },
                navigationIcon = {
                    IconButton(onClick = onNavigateBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back")
                    }
                },
            )
        }
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(rememberScrollState())
        ) {
            // Account section (authenticated only)
            if (isAuthenticated) {
                SectionHeader("Account")

                SettingsRow(
                    icon = Icons.Default.Star,
                    title = "Subscription",
                    subtitle = currentTier.displayName,
                    showChevron = true,
                    onClick = onNavigateToSubscription,
                )

                SettingsRow(
                    icon = Icons.Default.Security,
                    title = "Account security",
                    showChevron = true,
                    onClick = onNavigateToAccountSecurity,
                )

                manageSubscriptionUrl?.let { url ->
                    SettingsRow(
                        icon = Icons.Default.ManageAccounts,
                        title = "Manage subscription",
                        subtitle = "Change or cancel in Google Play",
                        showChevron = true,
                        onClick = { SafeLinkLauncher.openUrl(context, url) },
                    )
                }

                SettingsRow(
                    icon = Icons.Default.Refresh,
                    title = "Restore Purchases",
                    onClick = onRestorePurchases,
                )

                HorizontalDivider(modifier = Modifier.padding(horizontal = 16.dp))
            }

            // General
            SectionHeader("General")

            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 12.dp)
                    .semantics { contentDescription = "Version $appVersion" },
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(
                    Icons.Default.Info,
                    contentDescription = null,
                    modifier = Modifier.size(24.dp),
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Spacer(modifier = Modifier.width(12.dp))
                Text("Version", style = MaterialTheme.typography.bodyLarge)
                Spacer(modifier = Modifier.weight(1f))
                Text(
                    text = appVersion,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }

            HorizontalDivider(modifier = Modifier.padding(horizontal = 16.dp))

            // Privacy & Data (consent toggles)
            SectionHeader("Privacy & Data")

            // The assistant is the only thing that reads this switch
            // (AskPulseRepository), so that is what it says.
            SettingsToggleRow(
                icon = Icons.Default.PrivacyTip,
                title = "Location Data",
                subtitle = "Send your approximate location with questions to the assistant",
                checked = locationConsent,
                onCheckedChange = onToggleLocationConsent,
            )

            // Both live on the account, so signed out there is nothing to set.
            if (isAuthenticated) {
                PreferenceSwitchRow(
                    icon = Icons.Default.Email,
                    title = "Weekly picks email",
                    footer = "The Sunday email with this week's best events. Also controllable on the website.",
                    preference = emailPreferences.weekly,
                    onCheckedChange = onToggleWeeklyEmail,
                    onRetry = onRetryWeeklyEmail,
                )
                PreferenceSwitchRow(
                    icon = Icons.Default.Email,
                    title = "Account and activity emails",
                    footer = "Getting-started tips after you join, notes when you hit a milestone, and a nudge " +
                        "if you haven't visited in a while. Security and password emails always send. " +
                        "Also controllable on the website.",
                    preference = emailPreferences.account,
                    onCheckedChange = onToggleAccountEmail,
                    onRetry = onRetryAccountEmail,
                )
            }

            // XPLAT-016. The account's "Personalized suggestions" switch, the
            // same one as on the web. It lives on the profile, so signed out
            // there is nothing to change and the row is not shown.
            if (isAuthenticated) {
                PersonalizationRow(
                    preference = personalization,
                    onCheckedChange = onTogglePersonalization,
                    onRetry = onRetryPersonalization,
                )

                if (showTasteSignals) {
                    SettingsRow(
                        icon = Icons.Default.Tune,
                        title = "What shapes your picks",
                        showChevron = true,
                        onClick = onNavigateToTasteSignals,
                    )
                }
            }

            SettingsToggleRow(
                icon = Icons.Default.Info,
                title = "Analytics",
                subtitle = "Help improve the app with usage data",
                checked = analyticsConsent,
                onCheckedChange = onToggleAnalyticsConsent,
            )

            HorizontalDivider(modifier = Modifier.padding(horizontal = 16.dp))

            // Notifications
            SectionHeader("Notifications")

            SettingsRow(
                icon = Icons.Default.Notifications,
                title = "Notification Settings",
                onClick = { openNotificationSettings(context) },
            )

            HorizontalDivider(modifier = Modifier.padding(horizontal = 16.dp))

            // About
            SectionHeader("About")

            SettingsRow(
                icon = Icons.Default.Language,
                title = "Website",
                onClick = {
                    if (!SafeLinkLauncher.openUrl(context, Config.SITE_URL)) onNavigateToWebView(Config.SITE_URL)
                },
            )

            SettingsRow(
                icon = Icons.Default.Email,
                title = "Contact Support",
                onClick = {
                    val mail = Intent(Intent.ACTION_SENDTO, Uri.parse("mailto:${Config.SUPPORT_EMAIL}"))
                    if (!SafeLinkLauncher.start(context, mail)) showSupportFallback = true
                },
            )

            if (isAuthenticated) {
                SettingsRow(
                    icon = Icons.Default.Forum,
                    title = "Your requests",
                    showChevron = true,
                    onClick = onNavigateToSupportRequests,
                )
            }

            SettingsRow(
                icon = Icons.Default.Security,
                title = "Privacy Policy",
                onClick = { onNavigateToWebView("${Config.SITE_URL}/privacy-policy") },
            )

            SettingsRow(
                icon = Icons.Default.Description,
                title = "Terms of Service",
                onClick = { onNavigateToWebView("${Config.SITE_URL}/terms") },
            )

            SettingsRow(
                icon = Icons.Default.StarRate,
                title = "Rate Des Moines Insider",
                onClick = { openPlayStore(context) },
            )

            HorizontalDivider(modifier = Modifier.padding(horizontal = 16.dp))

            // Danger Zone (authenticated only)
            if (isAuthenticated) {
                SectionHeader("Account Data")

                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable(enabled = !isExporting && pendingExport == null) { onExportData() }
                        .padding(horizontal = 16.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (isExporting) {
                        CircularProgressIndicator(
                            modifier = Modifier.size(24.dp),
                            strokeWidth = 2.dp,
                        )
                    } else {
                        Icon(
                            Icons.Default.Download,
                            contentDescription = null,
                            modifier = Modifier.size(24.dp),
                            tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    Spacer(modifier = Modifier.width(12.dp))
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            if (isExporting) "Preparing Your Data..." else "Export My Data",
                            style = MaterialTheme.typography.bodyLarge,
                        )
                        Text(
                            "Download a copy of everything we store about your account",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }

                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable(enabled = !isDeleting) { onRequestDelete() }
                        .padding(horizontal = 16.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (isDeleting) {
                        CircularProgressIndicator(
                            modifier = Modifier.size(24.dp),
                            strokeWidth = 2.dp,
                        )
                        Spacer(modifier = Modifier.width(12.dp))
                        Text(
                            "Deleting Account...",
                            color = MaterialTheme.colorScheme.error,
                            style = MaterialTheme.typography.bodyLarge,
                        )
                    } else {
                        Icon(
                            Icons.Default.Delete,
                            contentDescription = "Delete your account",
                            modifier = Modifier.size(24.dp),
                            tint = MaterialTheme.colorScheme.error,
                        )
                        Spacer(modifier = Modifier.width(12.dp))
                        Text(
                            "Delete Account",
                            color = MaterialTheme.colorScheme.error,
                            style = MaterialTheme.typography.bodyLarge,
                        )
                    }
                }

                HorizontalDivider(modifier = Modifier.padding(horizontal = 16.dp))
            }

            // Debug section (debug builds only)
            if (BuildConfig.DEBUG) {
                SectionHeader("Debug")

                SettingsRow(
                    icon = Icons.Default.BugReport,
                    title = "Reset Onboarding",
                    onClick = onResetOnboarding,
                )

                HorizontalDivider(modifier = Modifier.padding(horizontal = 16.dp))
            }

            Spacer(modifier = Modifier.height(32.dp))
        }
    }

    // Delete confirmation dialog
    if (showDeleteConfirmation) {
        AlertDialog(
            onDismissRequest = onDismissDelete,
            title = { Text("Delete Account?") },
            text = {
                Text(AccountDeletionResponse.CONFIRMATION_TEXT)
            },
            confirmButton = {
                TextButton(
                    onClick = onConfirmDelete,
                    colors = ButtonDefaults.textButtonColors(
                        contentColor = MaterialTheme.colorScheme.error
                    ),
                ) {
                    Text("Delete")
                }
            },
            dismissButton = {
                TextButton(onClick = onDismissDelete) {
                    Text("Cancel")
                }
            },
        )
    }

    // Store subscription still billing after deletion (AND-OVH-010). Shown
    // before sign-out, and not dismissable by tapping outside.
    storeSubscriptionNotice?.let { notice ->
        StoreSubscriptionNoticeDialog(
            notice = notice,
            onOpenManage = { SafeLinkLauncher.openUrl(context, it) },
            onAcknowledge = onAcknowledgeStoreSubscriptionNotice,
        )
    }

    // Export saved
    if (exportNotice != null) {
        AlertDialog(
            onDismissRequest = onDismissExportNotice,
            title = { Text("Export Saved") },
            text = { Text(exportNotice) },
            confirmButton = {
                TextButton(onClick = onDismissExportNotice) {
                    Text("OK")
                }
            },
        )
    }

    deletionFailure?.let { failure ->
        DeletionFailureDialog(
            failure = failure,
            onDismiss = onDismissDeletionFailure,
        )
    }

    // Error dialog
    if (errorMessage != null) {
        AlertDialog(
            onDismissRequest = onClearError,
            title = { Text("Error") },
            text = { Text(errorMessage) },
            confirmButton = {
                TextButton(onClick = onClearError) {
                    Text("OK")
                }
            },
        )
    }
}

/** Writes the export to the file the user picked. False on any I/O failure. */
private fun writeDataExport(context: Context, uri: Uri, json: String): Boolean = runCatching {
    val stream = context.contentResolver.openOutputStream(uri, "wt") ?: return@runCatching false
    stream.use { it.write(json.toByteArray(Charsets.UTF_8)) }
    true
}.getOrDefault(false)

private fun openNotificationSettings(context: Context) {
    val intent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
        putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
    }
    SafeLinkLauncher.start(context, intent)
}

private fun openPlayStore(context: Context) {
    val store = Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=${context.packageName}"))
    if (!SafeLinkLauncher.start(context, store)) {
        SafeLinkLauncher.openUrl(context, "https://play.google.com/store/apps/details?id=${context.packageName}")
    }
}

@Composable
private fun SupportFallbackDialog(onOpenContactForm: () -> Unit, onDismiss: () -> Unit) {
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("No email app found") },
        text = {
            Column {
                Text("Use the contact form, or write to us from another device:")
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(Config.SUPPORT_EMAIL, modifier = Modifier.weight(1f))
                    TextButton(
                        onClick = {
                            scope.launch {
                                clipboard.setClipEntry(
                                    ClipEntry(ClipData.newPlainText("Support email", Config.SUPPORT_EMAIL))
                                )
                            }
                        },
                    ) { Text("Copy") }
                }
            }
        },
        confirmButton = { TextButton(onClick = onOpenContactForm) { Text("Open contact form") } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Close") } },
    )
}

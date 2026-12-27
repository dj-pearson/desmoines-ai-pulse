package com.desmoines.aipulse.ui.screens.profile

import android.content.ActivityNotFoundException
import android.content.ContextWrapper
import android.content.Intent
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isToggleable
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.desmoines.aipulse.ui.screens.onboarding.OnboardingScreen
import com.desmoines.aipulse.ui.theme.DesMoinesInsiderTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** Settings, Profile and onboarding as TalkBack and a 200% font size meet them. */
@RunWith(AndroidJUnit4::class)
class AccountScreensTest {

    @get:Rule
    val compose = createComposeRule()

    @Composable
    private fun AtTwiceTheTextSize(content: @Composable () -> Unit) {
        val density = LocalDensity.current
        CompositionLocalProvider(LocalDensity provides Density(density.density, fontScale = 2f)) {
            DesMoinesInsiderTheme { content() }
        }
    }

    private fun switchNamed(title: String) = compose.onNode(isToggleable() and hasText(title))

    @Test
    fun everySettingsSwitchHasItsNameAndTogglesFromItsLabel() {
        val changes = mutableMapOf<String, Boolean>()
        compose.setContent {
            DesMoinesInsiderTheme {
                SettingsScreen(
                    isAuthenticated = true,
                    emailPreferences = EmailPreferencesState(PreferenceSwitch(enabled = true), PreferenceSwitch(enabled = false)),
                    personalization = PreferenceSwitch(enabled = false),
                    onToggleLocationConsent = { changes["Location Data"] = it },
                    onToggleWeeklyEmail = { changes["Weekly picks email"] = it },
                    onToggleAccountEmail = { changes["Account and activity emails"] = it },
                    onTogglePersonalization = { changes["Personalized Suggestions"] = it },
                    onToggleAnalyticsConsent = { changes["Analytics"] = it },
                )
            }
        }

        val expected = mapOf(
            "Location Data" to true,
            "Weekly picks email" to false,
            "Account and activity emails" to true,
            "Personalized Suggestions" to true,
            "Analytics" to true,
        )
        expected.forEach { (title, next) ->
            val row = switchNamed(title).performScrollTo()
            if (next) row.assertIsOff() else row.assertIsOn()
            row.assertHeightIsAtLeast(48.dp)
            compose.onNodeWithText(title).performClick()
        }
        assertEquals(expected, changes)
    }

    @Test
    fun anEmailValueThatCouldNotBeReadIsNotASwitch() {
        var retried = false
        compose.setContent {
            DesMoinesInsiderTheme {
                SettingsScreen(
                    isAuthenticated = true,
                    emailPreferences = EmailPreferencesState(weekly = PreferenceSwitch(loadFailed = true)),
                    onRetryWeeklyEmail = { retried = true },
                )
            }
        }
        switchNamed("Weekly picks email").assertDoesNotExist()
        compose.onNodeWithText("Couldn't load").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Retry").performClick()
        assertTrue(retried)
    }

    @Test
    fun suggestionsThatCouldNotBeReadAreNotShownAsOff() {
        var retried = false
        compose.setContent {
            DesMoinesInsiderTheme {
                SettingsScreen(
                    isAuthenticated = true,
                    emailPreferences = EmailPreferencesState(PreferenceSwitch(enabled = true), PreferenceSwitch(enabled = true)),
                    personalization = PreferenceSwitch(loadFailed = true),
                    onRetryPersonalization = { retried = true },
                )
            }
        }
        switchNamed("Personalized Suggestions").assertDoesNotExist()
        compose.onNodeWithText("Couldn't load").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Retry").performClick()
        assertTrue(retried)
    }

    @Test
    fun contactSupportWithNoMailAppOffersTheFormInsteadOfCrashing() {
        var opened: String? = null
        compose.setContent {
            val context = LocalContext.current
            val noHandlers = object : ContextWrapper(context) {
                override fun startActivity(intent: Intent) {
                    throw ActivityNotFoundException()
                }
            }
            CompositionLocalProvider(LocalContext provides noHandlers) {
                DesMoinesInsiderTheme { SettingsScreen(onNavigateToWebView = { opened = it }) }
            }
        }
        compose.onNodeWithText("Contact Support").performScrollTo().performClick()
        compose.onNodeWithText("Open contact form").performClick()
        assertTrue(opened.orEmpty().endsWith("/contact"))
    }

    @Test
    fun signInIsReachableAtTwiceTheTextSize() {
        var tapped = false
        compose.setContent {
            AtTwiceTheTextSize { ProfileScreen(isAuthenticated = false, onNavigateToAuth = { tapped = true }) }
        }
        compose.onNodeWithText("Sign In or Create Account").performScrollTo().assertIsDisplayed().performClick()
        assertTrue(tapped)
    }

    @Test
    fun onboardingCanBeFinishedAtTwiceTheTextSize() {
        var done = false
        compose.setContent { AtTwiceTheTextSize { OnboardingScreen(onComplete = { done = true }) } }
        compose.onNodeWithText("Next").assertIsDisplayed().performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Next").assertIsDisplayed().performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Get Started").assertIsDisplayed().performClick()
        assertTrue(done)
    }

    @Test
    fun aProfileThatDidNotLoadShowsNoForm() {
        var retried = false
        compose.setContent {
            DesMoinesInsiderTheme {
                ProfileScreen(isAuthenticated = true, loadState = ProfileLoadState.Failed, onRetryLoad = { retried = true })
            }
        }
        compose.onNodeWithText("Couldn't load your profile").assertExists()
        compose.onNodeWithText("Save Changes").assertDoesNotExist()
        compose.onNodeWithText("Try again").performScrollTo().performClick()
        assertTrue(retried)
    }

    @Test
    fun saveIsDisabledUntilSomethingChanged() {
        compose.setContent {
            DesMoinesInsiderTheme {
                ProfileScreen(isAuthenticated = true, loadState = ProfileLoadState.Loaded, canSave = false)
            }
        }
        compose.onNodeWithText("Save Changes").performScrollTo().assertIsNotEnabled()
    }
}

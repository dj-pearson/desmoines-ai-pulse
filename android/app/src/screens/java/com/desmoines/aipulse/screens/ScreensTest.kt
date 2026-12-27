package com.desmoines.aipulse.screens

import android.Manifest
import android.graphics.Bitmap
import android.graphics.Rect
import android.os.SystemClock
import android.view.InputDevice
import android.view.MotionEvent
import android.view.accessibility.AccessibilityNodeInfo
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.desmoines.aipulse.BuildConfig
import com.desmoines.aipulse.MainActivity
import com.desmoines.aipulse.data.remote.SupabaseClientProvider
import com.desmoines.aipulse.util.OnboardingPreferences
import com.google.android.apps.common.testing.accessibility.framework.AccessibilityCheckPreset
import com.google.android.apps.common.testing.accessibility.framework.AccessibilityCheckResult.AccessibilityCheckResultType
import com.google.android.apps.common.testing.accessibility.framework.Parameters
import com.google.android.apps.common.testing.accessibility.framework.uielement.AccessibilityHierarchyAndroid
import com.google.android.apps.common.testing.accessibility.framework.utils.contrast.BitmapImage
import io.github.jan.supabase.auth.auth
import io.github.jan.supabase.auth.providers.builtin.Email
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.Locale

/**
 * Takes a picture of every main screen, in light, dark and at font scale 2.0,
 * so someone without an emulator can look at the app.
 *
 * Compiled only with `-Pscreens`, which nothing but the `screens` job in
 * android-ci.yml passes. That job points the debug build at
 * scripts/app-screens/fixture-server.mjs, and the pictures are posted back to
 * that server, because a managed device is deleted along with its files.
 *
 * It drives the real MainActivity from outside, through UiAutomation, and not
 * through a Compose test rule: the rule's clock waits for a UI that never goes
 * idle while a shimmer or a map is on screen.
 *
 * A screen that never shows its text is still photographed, and fails the run
 * at the end. Accessibility findings are recorded and never fail it.
 */
@RunWith(AndroidJUnit4::class)
class ScreensTest {

    private enum class Mode(val label: String, val night: Boolean, val fontScale: String) {
        LIGHT("light", false, "1.0"),
        DARK("dark", true, "1.0"),
        LARGE_TEXT("large-text", false, "2.0"),
    }

    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val automation = instrumentation.uiAutomation
    private val context = instrumentation.targetContext
    private val missing = mutableListOf<String>()
    private var mode = Mode.LIGHT

    @After
    fun tearDown() {
        shell("cmd uimode night no")
        shell("settings put system font_scale 1.0")
    }

    @Test
    fun screens() {
        listOf(
            Manifest.permission.POST_NOTIFICATIONS,
            Manifest.permission.ACCESS_FINE_LOCATION,
            Manifest.permission.ACCESS_COARSE_LOCATION,
        ).forEach { automation.grantRuntimePermission(context.packageName, it) }
        runBlocking {
            val preferences = OnboardingPreferences(context)
            preferences.setOnboardingCompleted()
            preferences.setNotificationPrimingAnswered()
        }

        // Signed out first: signing in lasts for the rest of the install.
        for (each in Mode.entries) {
            use(each)
            open("profile")
            tap("Upgrade to premium", "Upgrade to Premium")
            capture("paywall", "Unlock Premium", pages = 3)

            open("profile")
            tap("Sign In or Create Account")
            capture("auth", "Forgot Password?", pages = 2)
        }

        runBlocking {
            SupabaseClientProvider.client!!.auth.signInWith(Email) {
                email = EMAIL
                password = PASSWORD
            }
        }

        for (each in Mode.entries) {
            use(each)
            open("home")
            capture("home", "Riverbank Jazz", pages = 4)

            open("event/$EVENT")
            capture("event-detail", "Riverbank Jazz", pages = 3)

            open("dining")
            capture("dining", "Copper Kettle", pages = 2)
            open("dining")
            tap("Openings and closings")
            capture("restaurant-openings", "Sakura Counter", pages = 2)

            open("restaurant/$RESTAURANT")
            capture("restaurant-detail", "Copper Kettle", pages = 3)

            open("search")
            capture("search-start", "Search", pages = 1)
            open("find-events?category=Music")
            capture("search-results", "Riverbank Jazz", pages = 1)

            open("map")
            // Markers draw on a surface with no text; give the camera time to settle.
            SystemClock.sleep(6_000)
            capture("map", "Map", pages = 1)

            open("home")
            tap("Explore", exact = true)
            capture("explore", "Neighborhoods", pages = 2)

            open("home")
            tap("Swipe", exact = true)
            capture("discover", "Discover", pages = 1)

            open("home")
            tap("Plan a trip with AI")
            capture("trip-planner", "Trip Planner", pages = 3)

            open("favorites")
            capture("saved", "Riverbank Jazz", pages = 2)

            open("profile")
            capture("profile", "Casey", pages = 3)
            open("profile")
            tap("Settings")
            capture("settings", "Settings", pages = 2)
        }

        assertTrue("Screens that never showed their content: $missing", missing.isEmpty())
    }

    // region Getting to a screen

    private fun use(next: Mode) {
        mode = next
        shell("cmd uimode night ${if (next.night) "yes" else "no"}")
        shell("settings put system font_scale ${next.fontScale}")
        SystemClock.sleep(1_500)
    }

    /** A new activity each time, so one screen's scroll or dialog cannot leak into the next. */
    private fun open(link: String) {
        // Not ActivityScenario: it knows its activity by the intent, and
        // MainActivity clears the link from the intent once it has handled it,
        // so the scenario waits forever for an activity that is already up.
        // 0x10008000 is NEW_TASK and CLEAR_TASK.
        shell(
            "am start -W -f 0x10008000 -a android.intent.action.VIEW" +
                " -d com.desmoines.aipulse://$link -n ${context.packageName}/${MainActivity::class.java.name}",
        )
        // CI's emulator image is a debuggable one, so the app's root warning
        // comes up over every launch.
        waitFor(ROOT_WARNING, timeout = 6_000)?.let {
            tapAt(it)
            SystemClock.sleep(700)
        }
    }

    private fun tap(vararg labels: String, exact: Boolean = false) {
        repeat(6) {
            for (label in labels) {
                waitFor(label, timeout = if (it == 0) 8_000 else 500, exact = exact)?.let { bounds ->
                    tapAt(bounds)
                    SystemClock.sleep(1_200)
                    return
                }
            }
            swipeUp()
        }
        note("[${mode.label}] Nothing labelled ${labels.first()} to tap.")
    }

    private fun waitFor(text: String, timeout: Long, exact: Boolean = false): Rect? {
        val deadline = SystemClock.uptimeMillis() + timeout
        do {
            find(automation.rootInActiveWindow, text, exact)?.let { return it }
            SystemClock.sleep(250)
        } while (SystemClock.uptimeMillis() < deadline)
        return null
    }

    /** Bounds of the first node on screen whose text or description matches. */
    private fun find(node: AccessibilityNodeInfo?, text: String, exact: Boolean): Rect? {
        node ?: return null
        val bounds = Rect().also(node::getBoundsInScreen)
        val matches = listOfNotNull(node.text, node.contentDescription).any {
            if (exact) it.toString().equals(text, ignoreCase = true) else it.contains(text, ignoreCase = true)
        }
        if (matches && node.isVisibleToUser && bounds.height() > 0 && bounds.width() > 0) return bounds
        for (i in 0 until node.childCount) {
            find(node.getChild(i), text, exact)?.let { return it }
        }
        return null
    }

    private fun tapAt(bounds: Rect) {
        val x = bounds.exactCenterX()
        val y = bounds.exactCenterY()
        val down = SystemClock.uptimeMillis()
        inject(down, down, MotionEvent.ACTION_DOWN, x, y)
        inject(down, down + 60, MotionEvent.ACTION_UP, x, y)
    }

    private fun swipeUp() {
        val screen = context.resources.displayMetrics
        val x = screen.widthPixels / 2
        shell("input swipe $x ${screen.heightPixels * 7 / 10} $x ${screen.heightPixels * 25 / 100} 400")
        SystemClock.sleep(900)
    }

    private fun inject(down: Long, at: Long, action: Int, x: Float, y: Float) {
        val event = MotionEvent.obtain(down, at, action, x, y, 0)
        event.source = InputDevice.SOURCE_TOUCHSCREEN
        automation.injectInputEvent(event, true)
        event.recycle()
    }

    private fun shell(command: String) {
        // Reading to the end is what waits for the command to finish.
        android.os.ParcelFileDescriptor.AutoCloseInputStream(automation.executeShellCommand(command))
            .use { it.readBytes() }
    }

    // endregion

    // region Recording a screen

    private fun capture(name: String, showing: String, pages: Int) {
        if (waitFor(showing, timeout = 25_000) == null) {
            missing += "$name (${mode.label})"
            note("[${mode.label}] $name: never showed \"$showing\".")
        }
        // Photos fade in after the text they belong to.
        SystemClock.sleep(2_000)
        val shot = automation.takeScreenshot()
        save(name, shot)
        audit(name, shot)
        for (page in 2..pages) {
            swipeUp()
            save("$name-$page", automation.takeScreenshot())
        }
    }

    /** Two thirds of the device's pixels: text stays sharp and a set downloads in one go. */
    private fun save(name: String, shot: Bitmap?) {
        if (shot == null) return note("[${mode.label}] $name: the device gave no screenshot.")
        val small = Bitmap.createScaledBitmap(shot, shot.width * 2 / 3, shot.height * 2 / 3, true)
        val bytes = ByteArrayOutputStream()
        small.compress(Bitmap.CompressFormat.JPEG, 85, bytes)
        post("${name}_${mode.label}.jpg", bytes.toByteArray())
    }

    /** Google's Accessibility Test Framework, the checks behind Accessibility Scanner. */
    private fun audit(name: String, shot: Bitmap?) {
        val lines = runCatching {
            val root = automation.rootInActiveWindow ?: error("no window to check")
            val hierarchy = AccessibilityHierarchyAndroid.newBuilder(root, context).build()
            val parameters = Parameters()
            // Contrast is read off the pixels, so it needs a readable bitmap.
            shot?.copy(Bitmap.Config.ARGB_8888, false)?.let { parameters.putScreenCapture(BitmapImage(it)) }
            AccessibilityCheckPreset.getAccessibilityHierarchyChecksForPreset(AccessibilityCheckPreset.LATEST)
                .flatMap { it.runCheckOnHierarchy(hierarchy, null, parameters) }
                .filter { it.type == AccessibilityCheckResultType.ERROR || it.type == AccessibilityCheckResultType.WARNING }
                .map {
                    val element = it.element
                    val label = element?.text ?: element?.contentDescription ?: ""
                    "  ${it.type} ${it.sourceCheckClass.simpleName}: ${it.getMessage(Locale.US)}" +
                        " | \"${label.toString().take(80)}\" | ${element?.boundsInScreen}"
                }
        }.getOrElse { listOf("  the check did not finish: $it") }
        append("accessibility.txt", "$name (${mode.label}): ${lines.size} finding(s)\n" + lines.joinToString("") { "$it\n" })
    }

    private fun note(text: String) = append("notes.txt", "$text\n")

    /** The server adds to a .txt file and replaces a picture. */
    private fun append(file: String, text: String) = post(file, text.toByteArray())

    private fun post(file: String, body: ByteArray) {
        val connection = URL("${BuildConfig.SUPABASE_URL}/__screens/$file").openConnection() as HttpURLConnection
        connection.requestMethod = "POST"
        connection.doOutput = true
        connection.outputStream.use { it.write(body) }
        check(connection.responseCode == 200) { "The fixture server refused $file: ${connection.responseCode}" }
        connection.disconnect()
    }

    // endregion

    private companion object {
        // Keep equal to scripts/app-screens/rows.mjs.
        const val EMAIL = "casey.fixture@example.com"
        const val PASSWORD = "Fixture-password-1"
        const val EVENT = "20000000-0000-4000-8000-000000000001"
        const val RESTAURANT = "10000000-0000-4000-8000-000000000001"
        const val ROOT_WARNING = "I Understand"
    }
}

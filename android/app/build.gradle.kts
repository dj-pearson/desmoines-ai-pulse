import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.hilt.android)
    alias(libs.plugins.ksp)
    alias(libs.plugins.google.services)
}

// Load local.properties for Supabase credentials (gitignored)
val localProperties = Properties().apply {
    val localPropsFile = rootProject.file("local.properties")
    if (localPropsFile.exists()) {
        localPropsFile.inputStream().use { load(it) }
    }
}

// One lookup for every credential and signing value, so the release guards
// below check exactly what gets baked into BuildConfig and the signing config.
// A -PKEY=value on the command line wins over local.properties; that is what
// lets the guards be exercised without editing the gitignored file.
fun configValue(key: String): String =
    (findProperty(key) as String?) ?: localProperties.getProperty(key, "")

// Fail fast if a RELEASE artifact is built without what it needs. Two
// different requirements with two different scopes, so they are two checks.
val requestedReleaseTasks = gradle.startParameter.taskNames.joinToString(" ").lowercase()

// Tasks that compile release code. Anything here without working credentials
// (requiredReleaseCredentials below) produces an app that installs and then
// does nothing. A missing Maps key got an AAB rejected by Google Play for
// Broken Functionality; never let that artifact build again.
val buildsReleaseCode = listOf("bundlerelease", "assemblerelease", "publish")
    .any { requestedReleaseTasks.contains(it) }

// Tasks that produce something you could actually ship. assembleRelease is
// deliberately NOT in this list: android-ci.yml runs it (on pushes to main
// that touch android/, and on manual dispatch) with no keystore at all,
// because its job is to exercise R8 and catch a ProGuard rule that strips
// something the app needs. That APK is unsigned and never published.
val buildsShippableArtifact = listOf("bundlerelease", "publish")
    .any { requestedReleaseTasks.contains(it) }

// A release build that will be signed is shippable whatever task produced it:
// android-release.yml's apk option runs assembleRelease with the upload
// keystore, and that APK installs like any other. Only the unsigned
// assembleRelease above may carry CI's placeholder credentials.
val signsReleaseArtifact = buildsReleaseCode &&
    (buildsShippableArtifact || configValue("RELEASE_KEYSTORE_FILE").isNotBlank())

// Without any of these, release code installs and then does nothing. A blank
// GOOGLE_MAPS_API_KEY crashes the Map tab, blank Supabase keys leave every
// screen empty, and a blank or placeholder GOOGLE_WEB_CLIENT_ID turns
// "Continue with Google" into a button that does nothing a reviewer can see.
val requiredReleaseCredentials = listOf(
    "SUPABASE_URL",
    "SUPABASE_ANON_KEY",
    "GOOGLE_MAPS_API_KEY",
    "GOOGLE_WEB_CLIENT_ID",
)

fun failForMissing(what: String, keys: List<String>, rejectPlaceholders: Boolean = false) {
    val missing = keys.filter { key ->
        val value = configValue(key)
        value.isBlank() || (rejectPlaceholders && value.contains("placeholder", ignoreCase = true))
    }
    if (missing.isNotEmpty()) {
        val problem = if (rejectPlaceholders) "Missing or placeholder" else "Missing"
        throw GradleException(
            "Release build aborted: $what. $problem in local.properties (or -P): " +
                "${missing.joinToString()}. Populate them with real values before " +
                "building a release artifact (they are absent from the gitignored " +
                "working copy)."
        )
    }
}

if (buildsReleaseCode) {
    // Checked before the signing inputs, so a bad credential is named even when
    // the keystore is also wrong. Placeholders are rejected only for a signed
    // build; android-ci.yml's unsigned assembleRelease uses them on purpose.
    failForMissing(
        "the app cannot function without its backend credentials",
        requiredReleaseCredentials,
        rejectPlaceholders = signsReleaseArtifact,
    )
}

if (buildsShippableArtifact) {
    // Without these the release signingConfig below is skipped and the build
    // still reports success, handing you an artifact with no release signature
    // that looks exactly like a good one until Play rejects the upload. All
    // four are needed: a keystore path with a blank password fails later, in a
    // message that does not name the cause.
    failForMissing(
        "a shippable release artifact cannot be signed",
        listOf(
            "RELEASE_KEYSTORE_FILE",
            "RELEASE_KEYSTORE_PASSWORD",
            "RELEASE_KEY_ALIAS",
            "RELEASE_KEY_PASSWORD",
        ),
    )
    val keystore = file(configValue("RELEASE_KEYSTORE_FILE"))
    if (!keystore.exists()) {
        throw GradleException(
            "Release build aborted: RELEASE_KEYSTORE_FILE points at " +
                "${keystore.absolutePath}, which does not exist. Fix the path in " +
                "local.properties, or restore the keystore from wherever it is kept."
        )
    }
}

/**
 * -Pscreens adds the test that photographs every main screen (src/screens,
 * run by the `screens` job in android-ci.yml through scripts/app-screens.mjs).
 * Without the property none of it is configured: no source, no dependency, no
 * device, and no manifest change, so ordinary and release builds are untouched.
 */
val takesScreens = providers.gradleProperty("screens").isPresent

android {
    namespace = "com.desmoines.aipulse"
    compileSdk = 37

    defaultConfig {
        applicationId = "com.desmoines.aipulse"
        minSdk = 26
        targetSdk = 36
        versionCode = 6
        versionName = "1.0.0"

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"

        // Supabase credentials from local.properties (never hardcoded)
        buildConfigField("String", "SUPABASE_URL", "\"${configValue("SUPABASE_URL")}\"")
        buildConfigField("String", "SUPABASE_ANON_KEY", "\"${configValue("SUPABASE_ANON_KEY")}\"")
        buildConfigField("String", "GOOGLE_WEB_CLIENT_ID", "\"${configValue("GOOGLE_WEB_CLIENT_ID")}\"")
        buildConfigField("String", "GOOGLE_MAPS_API_KEY", "\"${configValue("GOOGLE_MAPS_API_KEY")}\"")

        // Google Maps API key as manifest placeholder
        manifestPlaceholders["GOOGLE_MAPS_API_KEY"] = configValue("GOOGLE_MAPS_API_KEY")

        ndk {
            debugSymbolLevel = "SYMBOL_TABLE"
        }
    }

    signingConfigs {
        create("release") {
            val keystorePath = configValue("RELEASE_KEYSTORE_FILE")
            if (keystorePath.isNotBlank()) {
                storeFile = file(keystorePath)
                storePassword = configValue("RELEASE_KEYSTORE_PASSWORD")
                keyAlias = configValue("RELEASE_KEY_ALIAS")
                keyPassword = configValue("RELEASE_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
            val releaseKeystore = configValue("RELEASE_KEYSTORE_FILE")
            if (releaseKeystore.isNotBlank()) {
                signingConfig = signingConfigs.getByName("release")
            } else if (buildsReleaseCode) {
                // Reachable only from assembleRelease, which the guard above
                // lets through on purpose. Say so, because a release build that
                // prints BUILD SUCCESSFUL and leaves you an artifact carrying no
                // release signature is the kind of thing you discover at upload.
                project.logger.warn(
                    "No RELEASE_KEYSTORE_FILE in local.properties, so no release " +
                        "signing config is applied. This build is fine for checking " +
                        "R8 output; the artifact it produces is NOT shippable."
                )
            }
        }

        // AND-AUDIT-018 AC6: "Verify each narrowing on a real minified build.
        // R8 breakage is a runtime failure, not a compile error." That has been
        // the blocker on this whole story - assembleRelease proves a keep rule
        // COMPILES, and nothing proved the minified app RUNS.
        //
        // This build type is release's R8 configuration signed with the debug
        // key, so the instrumentation suite can be installed on the managed
        // device from AND-AUDIT-014 and run against shrunk, obfuscated code. The
        // release variant stays unsigned without a keystore and cannot be
        // installed, which is why this exists rather than testing release
        // directly.
        //
        // Not shippable and not meant to be: debug-signed, and Play would refuse
        // it.
        create("minified") {
            initWith(getByName("release"))
            signingConfig = signingConfigs.getByName("debug")
            matchingFallbacks += listOf("release")
            isDebuggable = false
            // AGP runs R8 over the TEST apk too when testBuildType points here.
            // See proguard-test-rules.pro: the app stays fully minified, the
            // test apk is left alone so it cannot add its own failure mode.
            testProguardFiles("proguard-test-rules.pro")
        }
    }

    // Instrumentation tests run against debug by default because that is the
    // fast path. -PminifiedTests points them at the R8 output instead:
    //
    //     ./gradlew :app:pixel6api34MinifiedAndroidTest -PminifiedTests
    testBuildType = if (project.hasProperty("minifiedTests")) "minified" else "debug"

    bundle {
        language { enableSplit = true }
        density { enableSplit = true }
        abi { enableSplit = true }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlin {
        jvmToolchain(17)
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    @Suppress("UnstableApiUsage")
    if (takesScreens) {
        sourceSets.getByName("androidTest").kotlin.srcDir("src/screens/java")
        // "debug", never "main": the exception that allows plain http to the
        // fixture server must have no way into a release build.
        sourceSets.getByName("debug") {
            manifest.srcFile("src/screens/AndroidManifest.xml")
            res.srcDir("src/screens/res")
        }
    }

    testOptions {
        // AND-AUDIT-014. Audited 2026-08-29 by turning this off and running the
        // suite: 12 failures across 6 classes, and exactly one cause -
        // "Method w in android.util.Log not mocked" and the same for e. Nothing
        // else in 346 tests depends on a defaulted framework return.
        //
        // Kept, because the alternative is worse than it looks: stubbing Log
        // globally needs a JUnit 5 extension registered through
        // META-INF/services, and AGP is not putting src/test/resources on the
        // unit-test runtime classpath - the compiled extension class arrives,
        // the services file and junit-platform.properties do not. Applied
        // per-class with @ExtendWith it works. See the AND-AUDIT-014 notes.
        //
        // The real risk this flag carries is that a test can assert on a
        // silently-defaulted value, so verifyUnitTestExecution below covers the
        // failure mode that actually bit: a suite that runs nothing and passes.
        unitTests.isReturnDefaultValues = true

        // AND-AUDIT-014 AC3. ArticleMarkdownTest has existed since the
        // ClickableText -> LinkAnnotation migration and has never run anywhere:
        // no workflow invokes connectedCheck, and nothing in this file described
        // a device to run it on. Six tests covering composition, semantics and
        // link hit-testing - the three things a JVM unit test cannot reach.
        //
        // aosp-atd is the Automated Test Device image: no Play services, no
        // system UI, boots headless in a fraction of the time a full image
        // takes, and is the image Google ships for exactly this. API 34 rather
        // than compileSdk 37 because an ATD image is published for 34 and the
        // test exercises Compose, not platform APIs.
        //
        // Run it with:  ./gradlew :app:pixel6api34DebugAndroidTest
        managedDevices {
            localDevices {
                create("pixel6api34") {
                    device = "Pixel 6"
                    apiLevel = 34
                    systemImageSource = "aosp-atd"
                }
                // targetSdk, for the TLS key-exchange probe only (WEB-SEC-092,
                // .github/workflows/mobile-tls-probe.yml). Nothing in
                // android-ci.yml runs it. There is no API 26 (minSdk) device:
                // managed devices do not capture logcat below API 29, so the
                // probe's line is lost there (run 47199389599).
                create("pixel6api36") {
                    device = "Pixel 6"
                    apiLevel = 36
                    systemImageSource = "aosp"
                }
                // A full image with Play services: the ATD image above does not
                // draw to a real screen, and the map needs Play services.
                if (takesScreens) {
                    create("screens") {
                        device = "Pixel 6"
                        apiLevel = 34
                        systemImageSource = "google"
                    }
                }
            }
        }
    }

    lint {
        // AND-AUDIT-013. Both of these were false, so `./gradlew lint` in
        // android-ci.yml always passed and every finding landed in an HTML
        // report nobody opened. Fifteen locale bugs, a missing
        // POST_NOTIFICATIONS declaration and unguarded startActivity calls
        // all shipped while lint knew about them.
        //
        // The release variant is the one that ships, so it is the one that
        // most needs checking.
        checkReleaseBuilds = true
        abortOnError = true

        // The 202 findings that existed when the gate went up. This exists
        // so NEW findings fail the build; it is not a verdict that any of
        // them is acceptable. See the AND-AUDIT-013 notes in prd.json for
        // the per-category triage, and burn it down rather than growing it.
        baseline = file("lint-baseline.xml")
    }
}

tasks.withType<Test> {
    useJUnitPlatform()

    // Three parity suites (DeepLinkManifestParityTest, ShortcutManifestParityTest,
    // RouteRegistrationTest) read project files as TEXT rather than exercising
    // compiled code, and Gradle cannot see that.
    //
    // ONLY THE NON-COMPILED ONES NEED DECLARING, which was worth measuring
    // rather than listing everything the tests read. A .kt file under
    // src/main/java is already an input by way of the classes it compiles to:
    // renaming a host in DeepLinkHandler.kt fails the parity tests with no
    // declaration at all. The manifest, res/xml and an androidTest source are
    // on no unit-test classpath, so without these lines the task stays
    // UP-TO-DATE when they change.
    //
    // Measured, because the failure is silent: deleting a host from the manifest
    // left testDebugUnitTest UP-TO-DATE and the build GREEN, while the same edit
    // under --rerun-tasks failed correctly. CI never sees it - it checks out
    // fresh - so the only person the stale guard misleads is whoever is editing.
    inputs.files(
        layout.projectDirectory.file("src/main/AndroidManifest.xml"),
        layout.projectDirectory.file("src/main/res/xml/shortcuts.xml"),
        layout.projectDirectory.file("src/androidTest/java/com/desmoines/aipulse/util/ShortcutDispatcherUriTest.kt"),
    )
        .withPropertyName("sourceParityInputs")
        .withPathSensitivity(PathSensitivity.RELATIVE)

    // AND-AUDIT-047 AC3: RestaurantHoursFixtureTest reads the hours_json cases
    // the web vitest also reads, from outside the module.
    inputs.file(layout.projectDirectory.file("../../tests/fixtures/restaurant-hours-cases.json"))
        .withPropertyName("restaurantHoursFixture")
        .withPathSensitivity(PathSensitivity.RELATIVE)

    // EventCategoryTest and EventStatusTest hold the app to the vocabularies the
    // edge functions write, read from the files those functions import.
    inputs.files(
        layout.projectDirectory.file("../../supabase/functions/_shared/eventCategories.json"),
        layout.projectDirectory.file("../../supabase/functions/_shared/eventStatusCases.json"),
    )
        .withPropertyName("sharedEventVocabularies")
        .withPathSensitivity(PathSensitivity.RELATIVE)

    // RestaurantSharedCasesTest: the web's ledger lines and holiday card lines.
    inputs.files(
        layout.projectDirectory.file("../../tests/fixtures/restaurant-ledger-cases.json"),
        layout.projectDirectory.file("../../tests/fixtures/restaurant-hours-trust-cases.json"),
    )
        .withPropertyName("restaurantSharedCases")
        .withPathSensitivity(PathSensitivity.RELATIVE)

    // PolicyVersionsTest and InterestCatalogTest compare the app's copies with
    // the web's.
    inputs.files(
        layout.projectDirectory.file("../../src/lib/policyVersions.ts"),
        layout.projectDirectory.file("../../src/lib/interests.ts"),
    )
        .withPropertyName("webParityInputs")
        .withPathSensitivity(PathSensitivity.RELATIVE)
}

// AND-AUDIT-014: make a suite that ran nothing fail.
//
// EventsRemoteDataSourceTest's seven tests were discovered as ZERO for an
// unknown length of time and every build stayed green, because a Gradle test
// task that executes no tests succeeds. BUILD SUCCESSFUL is not a test result,
// and until this task existed nothing in either workflow could tell the
// difference between 346 passing tests and none.
//
// A floor rather than an exact count: adding tests must not need a build edit,
// and deleting a class deliberately is a one-line ratchet. Set just below the
// current total so the exact regression above - losing one class of seven -
// fails here.
val unitTestFloor = 340

val verifyUnitTestExecution = tasks.register("verifyUnitTestExecution") {
    description = "Fails if the unit test suite reported implausibly few tests, or skipped any."
    group = "verification"
    val resultsDir = layout.buildDirectory.dir("test-results/testDebugUnitTest")
    val floor = unitTestFloor
    doLast {
        val dir = resultsDir.get().asFile
        val reports = dir.listFiles { f: java.io.File ->
            f.name.startsWith("TEST-") && f.name.endsWith(".xml")
        }?.toList().orEmpty()

        check(reports.isNotEmpty()) {
            "No JUnit XML under $dir. The test task reported success without producing " +
                "a single report, which is the exact shape of a suite that ran nothing."
        }

        val counts = Regex("""tests="(\d+)" skipped="(\d+)" failures="(\d+)" errors="(\d+)"""")
        var tests = 0; var skipped = 0; var failures = 0; var errors = 0
        reports.forEach { report ->
            counts.find(report.readText())?.let {
                tests += it.groupValues[1].toInt()
                skipped += it.groupValues[2].toInt()
                failures += it.groupValues[3].toInt()
                errors += it.groupValues[4].toInt()
            }
        }

        check(tests >= floor) {
            "Only $tests unit tests executed; expected at least $floor. Either tests were " +
                "lost to a discovery failure, or the floor in app/build.gradle.kts needs " +
                "lowering deliberately."
        }
        check(skipped == 0) {
            "$skipped unit test(s) were skipped. A skipped test is not a passing test."
        }

        logger.lifecycle(
            "verifyUnitTestExecution: $tests tests, $skipped skipped, $failures failures, " +
                "$errors errors (floor $floor)",
        )
    }
}

// finalizedBy, not dependsOn: this must also report when the suite itself fails,
// and it must be impossible to run the tests without it.
tasks.matching { it.name == "testDebugUnitTest" }.configureEach {
    finalizedBy(verifyUnitTestExecution)
}

dependencies {
    // Core Android
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.core.splashscreen)
    implementation(libs.androidx.lifecycle.runtime.ktx)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.activity.compose)

    // Compose
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.ui)
    implementation(libs.compose.ui.graphics)
    implementation(libs.compose.ui.tooling.preview)
    implementation(libs.compose.material3)
    implementation(libs.compose.material3.window.size)
    implementation(libs.compose.material.icons.extended)
    implementation(libs.compose.navigation)

    // Hilt DI
    implementation(libs.hilt.android)
    ksp(libs.hilt.compiler)
    implementation(libs.hilt.navigation.compose)

    // Kotlin extensions
    implementation(libs.kotlinx.coroutines.core)
    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.kotlinx.serialization.json)
    implementation(libs.kotlinx.datetime)

    // Supabase
    implementation(platform(libs.supabase.bom))
    implementation(libs.supabase.postgrest)
    implementation(libs.supabase.auth)
    implementation(libs.supabase.realtime)
    implementation(libs.supabase.storage)
    implementation(libs.supabase.functions)

    // Ktor (HTTP engine for Supabase)
    implementation(libs.ktor.client.okhttp)

    // Google Sign-In (Credential Manager)
    implementation(libs.credentials)
    implementation(libs.credentials.play.services.auth)
    implementation(libs.googleid)

    // Room (offline cache)
    implementation(libs.room.runtime)
    implementation(libs.room.ktx)
    ksp(libs.room.compiler)

    // DataStore (preferences persistence)
    implementation(libs.datastore.preferences)

    // Coil (Image loading)
    implementation(libs.coil.compose)
    implementation(libs.coil.network.okhttp)

    // Google Maps
    implementation(libs.maps.compose)
    implementation(libs.play.services.location)
    implementation(libs.play.services.maps)

    // Google Play Billing
    implementation(libs.play.billing)

    // Security (Encrypted SharedPreferences)
    implementation(libs.security.crypto)

    // Biometric authentication (Face/Fingerprint)
    implementation(libs.biometric)

    // Firebase
    implementation(platform(libs.firebase.bom))
    implementation(libs.firebase.messaging)
    implementation(libs.firebase.analytics)

    // Testing - JUnit 5
    testImplementation(libs.junit5.api)
    testRuntimeOnly(libs.junit5.engine)
    testRuntimeOnly("org.junit.platform:junit-platform-launcher")
    testImplementation(libs.junit5.params)
    testImplementation(libs.mockk)
    testImplementation(libs.turbine)
    testImplementation(libs.kotlinx.coroutines.test)
    // No JUnit 4 on the unit-test classpath on purpose. `useJUnitPlatform()` is
    // set below and there is no vintage engine, so a JUnit 4 @Test would be
    // discovered by nothing and silently skipped while the build stayed green.
    // That is exactly what happened to EventsRemoteDataSourceTest's seven tests.

    // Android instrumentation tests
    androidTestImplementation(libs.androidx.junit)
    androidTestImplementation(libs.androidx.espresso.core)
    androidTestImplementation(platform(libs.compose.bom))
    androidTestImplementation(libs.compose.ui.test.junit4)
    androidTestImplementation(libs.hilt.android.testing)

    // AND-AUDIT-018 AC6. Under -PminifiedTests the app apk is R8'd, which inlines
    // androidx.tracing.Trace away entirely - release/mapping.txt shows its
    // methods folded into their callers and the class absent. androidx.test's
    // runner references it by name from the (unminified) test apk, so the
    // process died at handleBindApplication with ClassNotFoundException before a
    // single test was discovered: "Starting 0 tests", which a less careful read
    // could have taken for a pass.
    //
    // Giving the TEST apk its own copy rather than adding a keep to the app: a
    // keep would make the minified variant diverge from the release config it
    // exists to reproduce, which is the one thing this must not do.
    androidTestImplementation("androidx.tracing:tracing:1.2.0")
    kspAndroidTest(libs.hilt.compiler)
    if (takesScreens) {
        androidTestImplementation(libs.accessibility.test.framework)
    }

    debugImplementation(libs.compose.ui.tooling)
    debugImplementation(libs.compose.ui.test.manifest)
}

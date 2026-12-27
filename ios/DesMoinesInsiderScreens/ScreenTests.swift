import CoreLocation
import StoreKitTest
import XCTest

/// Takes a picture of every main screen, in light, dark and the largest
/// accessibility text size, so someone without a Mac can look at the app.
///
/// Not part of any normal run: only the `screens` job in ios-ci.yml builds this
/// target. That job builds the app against scripts/app-screens/fixture-server.mjs,
/// so the app itself holds no fixture code and nothing here can reach a Release
/// build.
///
/// A screen is recorded when the text it should show has arrived. If it never
/// does, the picture is taken anyway and the test fails, so a run full of
/// spinners cannot pass for a good one. Accessibility findings are written down
/// and do not fail the run.
@MainActor
final class ScreenTests: XCTestCase {

    /// Keep these equal to scripts/app-screens/rows.mjs.
    private enum Fixture {
        static let email = "casey.fixture@example.com"
        static let password = "Fixture-password-1"
        static let event = "20000000-0000-4000-8000-000000000001"
        static let restaurant = "10000000-0000-4000-8000-000000000001"
        static let eventTitle = "Riverbank Jazz"
        static let restaurantName = "Copper Kettle"
    }

    private enum Mode: String, CaseIterable {
        case light, dark
        case largeText = "large-text"

        var arguments: [String] {
            // The app's own theme setting as well as the phone's: the simulator
            // does not always hand a new appearance to an app it just launched.
            ["-UIPreferredContentSizeCategoryName",
             self == .largeText ? "UICTContentSizeCategoryAccessibilityXXXL" : "UICTContentSizeCategoryL",
             "-themeMode", self == .dark ? "dark" : "light"]
        }
    }

    private var app: XCUIApplication!
    private var storeKit: SKTestSession?
    private var mode = Mode.light

    /// CI gives each appearance its own simulator, or a run takes an hour.
    private let modes: [Mode] = {
        let only = ProcessInfo.processInfo.environment["SCREENS_MODE"].flatMap(Mode.init(rawValue:))
        return only.map { [$0] } ?? Mode.allCases
    }()
    private var missing: [String] = []

    private let output: URL = {
        let path = ProcessInfo.processInfo.environment["SCREENS_DIR"] ?? NSTemporaryDirectory()
        return URL(fileURLWithPath: path, isDirectory: true)
    }()

    override func setUp() async throws {
        continueAfterFailure = true
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        XCUIDevice.shared.orientation = .portrait
        XCUIDevice.shared.location = XCUILocation(location: CLLocation(latitude: 41.5868, longitude: -93.625))
        // The paywall shows prices only when StoreKit has products to give it.
        storeKit = try? SKTestSession(configurationFileNamed: "Products")
        storeKit?.disableDialogs = true
        if storeKit == nil { note("The StoreKit test session did not start; the paywall has no prices.") }
    }

    override func tearDown() async throws {
        app?.terminate()
        XCUIDevice.shared.appearance = .light
        XCTAssertTrue(missing.isEmpty, "Screens that never showed their content: \(missing.joined(separator: ", "))")
    }

    /// Named to run first: signing in lasts for the rest of the install.
    func test1SignedOut() {
        for mode in modes {
            // --uitesting skips the stored session, and --uiTestScreen opens the
            // paywall without spending a free save three times to get there.
            launch(mode, ["--uitesting", "--uiTestScreen", "paywall"])
            capture("paywall", showing: "Insider", pages: 3)

            launch(mode, ["--uitesting"])
            open("profile")
            tap("Sign In or Create Account")
            capture("auth", showing: "Forgot Password?", pages: 2)
        }
    }

    func test2SignedIn() {
        launch(.light)
        signIn()
        for mode in modes {
            launch(mode)
            capture("home", showing: "Ways to explore", Fixture.eventTitle, pages: 4)

            launch(mode)
            open("event/\(Fixture.event)")
            capture("event-detail", showing: "Doors open an hour", pages: 3)

            launch(mode)
            tapTab("Dining")
            capture("dining", showing: "Openings and closings", Fixture.restaurantName, pages: 2)
            launch(mode)
            tapTab("Dining")
            tap("Openings and closings")
            capture("restaurant-openings", showing: "The past 12 months", "Harbor Lights", pages: 2)

            launch(mode)
            open("restaurant/\(Fixture.restaurant)")
            capture("restaurant-detail", showing: "Wood-fired chicken", pages: 3)

            launch(mode)
            tapTab("Search")
            capture("search-start", showing: "Try Searching", pages: 1)
            // A category and not typed text: the field does not reliably take
            // focus from a test, and the results are the same screen.
            tap("Show Music events")
            capture("search-results", showing: "Paper Tigers", pages: 1)

            launch(mode)
            tapTab("Map")
            // Annotations carry their own labels; the tiles have no text to wait for.
            sleep(6)
            capture("map", showing: " places", pages: 1)

            launch(mode, ["--uitesting", "--uiTestScreen", "discover"])
            capture("discover", showing: "Trip Planner", pages: 2)

            launch(mode)
            open("discover/trip-planner")
            capture("trip-planner", showing: "AI Trip Planner", "Up to 14 days", pages: 3)

            launch(mode)
            open("favorites")
            capture("saved", showing: "Saved", Fixture.eventTitle, pages: 2)

            launch(mode)
            open("profile")
            capture("profile", showing: "Casey", pages: 2)
            openSettings()
            capture("settings", showing: "Appearance", pages: 2)
        }
    }

    // MARK: - Getting to a screen

    private func launch(_ mode: Mode, _ extra: [String] = []) {
        self.mode = mode
        app?.terminate()
        XCUIDevice.shared.appearance = mode == .dark ? .dark : .light
        app = XCUIApplication()
        app.launchArguments = mode.arguments + extra + [
            "-hasCompletedOnboarding", "YES",
            "-discover.hasSeenIntro.v1", "YES",
            // Three launches with a saved event asks for an App Store review.
            "-hasRequestedReview", "YES",
        ]
        app.launch()
        dismissSystemAlerts()
    }

    private func open(_ link: String) {
        // The tab view has to exist before a link has anywhere to go.
        _ = app.tabBars.firstMatch.waitForExistence(timeout: 20)
        app.open(URL(string: "com.desmoines.aipulse://\(link)")!)
        dismissSystemAlerts()
    }

    private func tapTab(_ name: String) {
        let tab = app.tabBars.buttons[name]
        guard tab.waitForExistence(timeout: 20) else { return note("No tab named \(name).") }
        tab.tap()
        dismissSystemAlerts()
    }

    private func element(containing text: String) -> XCUIElement {
        app.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS[c] %@", text)).firstMatch
    }

    private func tap(_ label: String) {
        let button = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", label)).firstMatch
        _ = button.waitForExistence(timeout: 15)
        // A row under the floating tab bar calls itself hittable, and the tap
        // goes to the tab bar. Rows further down may not exist until scrolled to.
        let floor = app.frame.maxY - 120
        for _ in 0..<30 {
            let near = button.exists && button.frame.minY < app.frame.maxY
            if near, button.isHittable, button.frame.maxY < floor {
                button.tap()
                sleep(1)
                return
            }
            // Small steps once it is in sight: at the largest text size a row is
            // a third of the screen, and a full swipe carries it off the top.
            if near {
                drag(from: 0.6, to: 0.45)
            } else {
                app.swipeUp()
            }
            // A tap on a list that is still gliding only stops it.
            sleep(1)
        }
        note("[\(mode.rawValue)] No button \"\(label)\" to tap.")
    }

    /// Settings is a sheet over Profile. Which touch opened it is written down,
    /// so a row that ignores people can be told from a test that missed it.
    private func openSettings() {
        tap("Settings")
        let sheet = app.navigationBars["Settings"]
        if sheet.waitForExistence(timeout: 5) { return }
        note("[\(mode.rawValue)] Settings did not open on the first tap.")
        saveImage("settings-not-open")
        let row = app.staticTexts["Settings"].firstMatch
        for _ in 0..<2 where row.exists {
            row.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
            if sheet.waitForExistence(timeout: 5) {
                return note("[\(mode.rawValue)] It opened on a touch at the middle of its text.")
            }
        }
        note("[\(mode.rawValue)] It did not open on two more touches either.")
    }

    private func drag(from: CGFloat, to: CGFloat) {
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: from))
        start.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: to)))
    }

    private func signIn() {
        open("profile")
        tap("Sign In or Create Account")
        let email = app.textFields["Email"]
        XCTAssertTrue(email.waitForExistence(timeout: 15), "No email field on the sign-in form")
        email.tap()
        dismissKeyboardTutorial()
        email.typeText(Fixture.email)
        let password = app.secureTextFields.firstMatch
        password.tap()
        password.typeText("\(Fixture.password)\n")
        // iOS offers to save the password over whatever comes next.
        sleep(3)
        dismissSystemAlerts()
        XCTAssertTrue(element(containing: "Casey").waitForExistence(timeout: 20)
            || app.buttons["Sign Out"].waitForExistence(timeout: 5), "Signing in did not reach the profile")
        saveImage("signed-in")
    }

    /// The first keyboard on a fresh simulator is covered by a swipe-typing tip.
    private func dismissKeyboardTutorial() {
        let tip = app.buttons["Continue"]
        if tip.waitForExistence(timeout: 1), app.keyboards.count > 0 { tip.tap() }
    }

    private func dismissSystemAlerts() {
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        for label in ["Allow Once", "Not Now", "Allow While Using App", "Don\u{2019}t Allow"] {
            for host in [springboard, app!] {
                let button = host.buttons[label]
                if button.exists { button.tap() }
            }
        }
    }

    // MARK: - Recording a screen

    /// `texts` has to include something no other screen has. Home lists the same
    /// events as the detail page, so a title alone would pass a picture of Home.
    /// The first has to be there before the picture; the others may turn up on a
    /// later page, because a list has no element for a row it has not reached.
    private func capture(_ name: String, showing texts: String..., pages: Int) {
        var waiting = texts.filter { !element(containing: $0).waitForExistence(timeout: $0 == texts[0] ? 25 : 5) }
        dismissSystemAlerts()
        // Photos fade in after the text they belong to.
        sleep(2)
        saveImage(name)
        audit(name)
        // The largest text fits about a third as much on a page.
        let last = pages > 1 && mode == .largeText ? pages + 2 : pages
        for page in 1..<max(last, 1) {
            app.swipeUp()
            sleep(1)
            saveImage("\(name)-\(page + 1)")
            waiting.removeAll { element(containing: $0).exists }
        }
        if !waiting.isEmpty {
            missing.append("\(name) (\(mode.rawValue))")
            note("[\(mode.rawValue)] \(name): never showed \"\(waiting.joined(separator: "\", \""))\".")
        }
    }

    /// Two thirds of the phone's 3x pixels: every word stays readable and a
    /// full set stays small enough to download in one go.
    private func saveImage(_ name: String) {
        let shot = XCUIScreen.main.screenshot().image
        let format = UIGraphicsImageRendererFormat()
        format.scale = 2
        format.opaque = true
        let size = CGSize(width: shot.size.width * shot.scale / 3, height: shot.size.height * shot.scale / 3)
        let data = UIGraphicsImageRenderer(size: size, format: format).jpegData(withCompressionQuality: 0.85) { _ in
            shot.draw(in: CGRect(origin: .zero, size: size))
        }
        do {
            try data.write(to: output.appendingPathComponent("\(name)_\(mode.rawValue).jpg"))
        } catch {
            XCTFail("Could not write \(name): \(error)")
        }
    }

    private func audit(_ name: String) {
        var findings: [String] = []
        do {
            try app.performAccessibilityAudit { issue in
                let label = issue.element?.label ?? ""
                let frame = issue.element.map { NSCoder.string(for: $0.frame) } ?? "no element"
                findings.append("  \(Self.kind(issue.auditType)): \(issue.compactDescription) | \"\(label.prefix(80))\" | \(frame)")
                // Handled: a finding is something to read, not a red build.
                return true
            }
        } catch {
            findings.append("  audit did not finish: \(error.localizedDescription)")
        }
        write("\(name) (\(mode.rawValue)): \(findings.count) finding(s)\n" + findings.map { $0 + "\n" }.joined(), to: "accessibility.txt")
    }

    private static func kind(_ type: XCUIAccessibilityAuditType) -> String {
        switch type {
        case .contrast: return "contrast"
        case .dynamicType: return "dynamic type"
        case .elementDetection: return "element detection"
        case .hitRegion: return "hit region"
        case .sufficientElementDescription: return "missing description"
        case .textClipped: return "text clipped"
        case .trait: return "trait"
        default: return "other"
        }
    }

    private func note(_ text: String) {
        write(text + "\n", to: "notes.txt")
    }

    private func write(_ text: String, to file: String) {
        let url = output.appendingPathComponent(file)
        let old = (try? String(contentsOf: url, encoding: .utf8)) ?? ""
        try? (old + text).write(to: url, atomically: true, encoding: .utf8)
    }
}

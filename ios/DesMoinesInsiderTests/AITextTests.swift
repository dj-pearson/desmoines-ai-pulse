import XCTest
@testable import DesMoinesInsider

/// The cases of src/lib/__tests__/aiText.test.ts.
final class AITextTests: XCTestCase {

    /// The stored enhanced_description of a real row, shortened.
    private let schedule = """
    **Enhanced Event Description:**

    **Iowa Cubs Baseball at Principal Park**

    Experience the thrill of America's pastime at beautiful Principal Park!

    Don't miss this opportunity to catch future big leaguers in action!

    **Location:**
    """

    func testLabelsAndFootersGo() {
        XCTAssertEqual(AIText.blocks(schedule), [
            .init(text: "Iowa Cubs Baseball at Principal Park", isHeading: true),
            .init(text: "Experience the thrill of America's pastime at beautiful Principal Park!", isHeading: false),
            .init(text: "Don't miss this opportunity to catch future big leaguers in action!", isHeading: false),
        ])
        XCTAssertEqual(
            AIText.stripLabels("**Baseball**\n\nLive baseball.\n\n**Category:** Sports\n**Location:** Principal Park"),
            "**Baseball**\n\nLive baseball."
        )
    }

    func testAnInlineLabelKeepsItsSentence() {
        XCTAssertEqual(AIText.stripLabels("Description: Join us for trivia night."), "Join us for trivia night.")
        XCTAssertEqual(AIText.stripLabels("**Event Summary:** Live jazz on the patio."), "Live jazz on the patio.")
        XCTAssertEqual(AIText.stripLabels("## Enhanced Description\nLive jazz."), "Live jazz.")
        XCTAssertEqual(AIText.stripLabels("Here's an enhanced description of the event:\n\nLive jazz."), "Live jazz.")
    }

    func testOrdinaryTextIsLeftAlone() {
        for plain in [
            "Description of the venue follows on the official site. Doors at 7.",
            "On September 11 we **remember, reflect, and serve.**",
            "Tickets: $20 at the door.",
            "**Location:** Principal Park",
        ] {
            XCTAssertEqual(AIText.stripLabels(plain), plain)
        }
    }

    func testHeadingsListsAndParagraphs() {
        let writeup = """
        # Table 128 | New American Dining

        Tucked inside the development at 220 SW 9th Street, Table 128
        serves New American food.

        ## What to order

        - The *seasonal* menu
        - **Brunch** on weekends
        """
        XCTAssertEqual(AIText.blocks(writeup), [
            .init(text: "Table 128 | New American Dining", isHeading: true),
            .init(
                text: "Tucked inside the development at 220 SW 9th Street, Table 128 serves New American food.",
                isHeading: false
            ),
            .init(text: "What to order", isHeading: true),
            .init(text: "The seasonal menu", isHeading: false),
            .init(text: "Brunch on weekends", isHeading: false),
        ])
    }

    func testInlineMarksGoAndLookAlikesStay() {
        XCTAssertEqual(
            AIText.plain("See [the listing](https://x.test) for `details`, my_var and 5* rating."),
            "See the listing for details, my_var and 5* rating."
        )
    }

    func testEmptyInputAndCRLF() {
        XCTAssertEqual(AIText.plain(nil), "")
        XCTAssertEqual(AIText.plain(""), "")
        XCTAssertEqual(AIText.stripLabels("**Description:**\r\n\r\nHello."), "Hello.")
        XCTAssertEqual(AIText.plain("One.\n\nTwo."), "One.\n\nTwo.")
    }

    // MARK: - On an event

    func testOnlyModelWrittenDescriptionsAreLabelled() {
        var event = Event(id: "e1", title: "Show", date: "2026-10-13T00:00:00Z", description: "From the venue.")
        XCTAssertFalse(event.descriptionIsAIWritten)
        event.enhancedDescription = "  "
        XCTAssertEqual(event.displayDescription, "From the venue.", "a blank column is no description")
        XCTAssertFalse(event.descriptionIsAIWritten)
        event.enhancedDescription = "**Enhanced Description:** A night of jazz."
        XCTAssertTrue(event.descriptionIsAIWritten)
        XCTAssertEqual(event.plainDescription, "A night of jazz.")
    }
}

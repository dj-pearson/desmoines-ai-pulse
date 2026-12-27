import Foundation

/// Model-written copy as plain paragraphs. A port of src/lib/aiText.ts, which
/// the site runs on the same columns: stored descriptions carry the model's
/// own labels ("**Enhanced Event Description:**"), an empty "**Location:**"
/// at the end, and markdown marks that Text prints as they are.
enum AIText {
    struct Block: Equatable {
        let text: String
        /// A markdown heading, or a line that was bold from end to end.
        let isHeading: Bool
    }

    // MARK: - Labels

    private static let labelNoun = "(?:description|summary|overview|write-?up|blurb|listing|copy)"
    private static let labelQualifiers = "(?:(?:ai|ai-enhanced|enhanced|improved|rewritten|revised|updated|new|seo"
        + "|full|short|brief|final|event|restaurant|venue|attraction)\\s+){0,3}"
    private static let footerKeys = "(?:category|location|venue|date|dates|time|times|when|where|price|prices|cost"
        + "|tickets|admission|address|website|contact|phone|hours)"

    /// A label line at the very start: optional hashes or bold, the label
    /// words, a colon, then the rest of the line, which is kept.
    private static let leadingLabel = regex(
        "^\\s*(?:#{1,6}\\s*)?(?:\\*\\*|__)?\\s*" + labelQualifiers + labelNoun
            + "\\s*(?::\\s*(?:\\*\\*|__)?|(?:\\*\\*|__)\\s*:|(?:\\*\\*|__)?(?=[ \\t]*(?:\\n|$)))[ \\t]*\\n?"
    )
    /// "Here's an enhanced description of the event:" on a line of its own.
    private static let leadingPreamble = regex(
        "^\\s*(?:sure[,!.]?\\s*)?(?:here(?:'s| is)|below is)\\b[^\\n]{0,160}:[ \\t]*(?:\\n|$)"
    )
    /// A trailing "**Location:** Principal Park" field, or an empty one.
    private static let footerLine = regex(
        "^\\s*(?:\\*\\*|__)" + footerKeys + "\\s*:\\s*(?:\\*\\*|__)\\s*[^\\n]{0,120}$"
            + "|^\\s*(?:\\*\\*|__)" + footerKeys + "(?:\\*\\*|__)\\s*:\\s*[^\\n]{0,120}$"
    )

    /// Removes the labels and wrapper fields a model puts around its answer,
    /// and keeps the substance and its markdown.
    static func stripLabels(_ text: String?) -> String {
        var t = (text ?? "")
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { return "" }

        // A preamble, a label, or both, in either order.
        for _ in 0..<3 {
            let before = t
            t = replace(leadingLabel, in: replace(leadingPreamble, in: t, with: ""), with: "")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            if t == before { break }
        }

        // A run of bolded "Key:" fields at the end, unless it is all there is.
        let lines = t.components(separatedBy: "\n")
        var end = lines.count
        while end > 0, isBlank(lines[end - 1]) || matches(footerLine, lines[end - 1]) { end -= 1 }
        if end > 0, end < lines.count { t = lines[..<end].joined(separator: "\n") }
        return t.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    // MARK: - Blocks

    private static let rule = regex("^(?:[-*_]\\s*){3,}$")
    private static let heading = regex("^#{1,6}\\s+(.*?)\\s*#*$")
    private static let wholeBold = regex("^(?:\\*\\*|__)([^*_]+?)(?:\\*\\*|__)[:.]?$")
    private static let listItem = regex("^(?:[-*+]|\\d+[.)])\\s+(.*)$")
    private static let quoteMark = regex("^>\\s?")

    /// Paragraphs as plain text. A heading, a fully bold line or a list item
    /// is a block of its own; other consecutive lines join into one paragraph.
    static func blocks(_ text: String?) -> [Block] {
        var blocks: [Block] = []
        var paragraph: [String] = []

        func append(_ raw: String, isHeading: Bool) {
            let plain = inlinePlain(raw)
            if !plain.isEmpty { blocks.append(Block(text: plain, isHeading: isHeading)) }
        }
        func flush() {
            append(paragraph.joined(separator: " "), isHeading: false)
            paragraph = []
        }

        for raw in stripLabels(text).components(separatedBy: "\n") {
            let line = raw.trimmingCharacters(in: .whitespaces)
            if line.isEmpty || matches(rule, line) {
                flush()
            } else if let title = firstGroup(heading, line) ?? firstGroup(wholeBold, line) {
                flush()
                append(title, isHeading: true)
            } else if let item = firstGroup(listItem, line) {
                flush()
                append(item, isHeading: false)
            } else {
                paragraph.append(replace(quoteMark, in: line, with: ""))
            }
        }
        flush()
        return blocks
    }

    /// The same text in paragraphs, for a calendar note or a share sheet.
    static func plain(_ text: String?) -> String {
        blocks(text).map(\.text).joined(separator: "\n\n")
    }

    // MARK: - Inline marks

    private static let inlineRules: [(NSRegularExpression, String)] = [
        // Images keep their alt text; links keep their label.
        (regex("!\\[([^\\]]*)\\]\\([^)]*\\)"), "$1"),
        (regex("\\[([^\\]]+)\\]\\([^)]*\\)"), "$1"),
        (regex("`+([^`]*)`+"), "$1"),
        (regex("(\\*\\*|__)(.+?)\\1"), "$2"),
        // Single-asterisk emphasis; a lone "*" (footnote, rating) stays.
        (regex("(^|[^\\w*])\\*(?!\\s)([^*\\n]+?)\\*(?!\\w)"), "$1$2"),
        // Underscores only at word edges, so snake_case survives.
        (regex("(^|[^\\w])_(?!\\s)([^_\\n]+?)_(?!\\w)"), "$1$2"),
        // Bold marks a cut left unpaired.
        (regex("\\*\\*|__"), ""),
        (regex("[ \\t]+"), " "),
    ]

    private static func inlinePlain(_ s: String) -> String {
        inlineRules.reduce(s) { text, rule in replace(rule.0, in: text, with: rule.1) }
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

    // MARK: - Regex helpers

    private static func regex(_ pattern: String) -> NSRegularExpression {
        // The patterns are literals above; AITextTests runs every one.
        // swiftlint:disable:next force_try
        try! NSRegularExpression(pattern: pattern, options: [.caseInsensitive])
    }

    private static func range(_ s: String) -> NSRange { NSRange(s.startIndex..., in: s) }

    private static func matches(_ regex: NSRegularExpression, _ s: String) -> Bool {
        regex.firstMatch(in: s, range: range(s)) != nil
    }

    private static func firstGroup(_ regex: NSRegularExpression, _ s: String) -> String? {
        guard let match = regex.firstMatch(in: s, range: range(s)), match.numberOfRanges > 1,
              let group = Range(match.range(at: 1), in: s) else { return nil }
        return String(s[group])
    }

    private static func replace(_ regex: NSRegularExpression, in s: String, with template: String) -> String {
        regex.stringByReplacingMatches(in: s, range: range(s), withTemplate: template)
    }

    private static func isBlank(_ s: String) -> Bool {
        s.trimmingCharacters(in: .whitespaces).isEmpty
    }
}

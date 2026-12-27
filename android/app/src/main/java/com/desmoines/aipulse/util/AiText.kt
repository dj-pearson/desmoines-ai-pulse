package com.desmoines.aipulse.util

/**
 * Cleans model-written text before it is shown. A port of src/lib/aiText.ts
 * (iOS AIText.swift): the model's own labels and footers go, then the markdown.
 */
object AiText {

    data class Block(val text: String, val isHeading: Boolean)

    private const val LABEL_NOUN = "(?:description|summary|overview|write-?up|blurb|listing|copy)"
    private const val LABEL_QUALIFIERS =
        """(?:(?:ai|ai-enhanced|enhanced|improved|rewritten|revised|updated|new|seo|full|short|brief|final|event|restaurant|venue|attraction)\s+){0,3}"""

    /** "**Enhanced Description:**" at the very start; text after it on the line stays. */
    private val LEADING_LABEL = Regex(
        """^\s*(?:#{1,6}\s*)?(?:\*\*|__)?\s*$LABEL_QUALIFIERS$LABEL_NOUN\s*""" +
            """(?::\s*(?:\*\*|__)?|(?:\*\*|__)\s*:|(?:\*\*|__)?(?=[ \t]*(?:\n|\z)))[ \t]*\n?""",
        RegexOption.IGNORE_CASE,
    )

    /** "Here's an enhanced description of the event:" on a line of its own. */
    private val LEADING_PREAMBLE = Regex(
        """^\s*(?:sure[,!.]?\s*)?(?:here(?:'s| is)|below is)\b[^\n]{0,160}:[ \t]*(?:\n|\z)""",
        RegexOption.IGNORE_CASE,
    )

    private const val FOOTER_KEYS =
        "(?:category|location|venue|date|dates|time|times|when|where|price|prices|cost|tickets|admission|address|website|contact|phone|hours)"

    /** "**Location:** Principal Park", or the label with nothing after it. */
    private val FOOTER_LINE = Regex(
        """^\s*(?:\*\*|__)$FOOTER_KEYS\s*(?::\s*(?:\*\*|__)|(?:\*\*|__)\s*:)\s*[^\n]{0,120}\z""",
        RegexOption.IGNORE_CASE,
    )

    /** The text without a model's labels and wrapper fields, markdown included. */
    fun stripLabels(text: String?): String {
        var t = text.orEmpty().replace(Regex("\r\n?"), "\n").trim()
        // A preamble, a label, or both in either order.
        for (pass in 0 until 3) {
            val before = t
            t = t.replaceFirst(LEADING_PREAMBLE, "").replaceFirst(LEADING_LABEL, "").trimStart()
            if (t == before) break
        }
        val lines = t.split("\n")
        val kept = lines.dropLastWhile { it.isBlank() || FOOTER_LINE.containsMatchIn(it) }
        // Fields that are the whole text aren't a footer.
        return if (kept.isEmpty()) t.trim() else kept.joinToString("\n").trim()
    }

    private val INLINE = listOf(
        // Images keep their alt text; links keep their label.
        Regex("""!\[([^\]]*)\]\([^)]*\)""") to "$1",
        Regex("""\[([^\]]+)\]\([^)]*\)""") to "$1",
        Regex("`+([^`]*)`+") to "$1",
        Regex("""(\*\*|__)(.+?)\1""") to "$2",
        // A lone "*" (a footnote, a rating) and snake_case stay.
        Regex("""(^|[^\w*])\*(?!\s)([^*\n]+?)\*(?!\w)""") to "$1$2",
        Regex("""(^|[^\w])_(?!\s)([^_\n]+?)_(?!\w)""") to "$1$2",
        // Bold markers left unpaired by a cut.
        Regex("""\*\*|__""") to "",
        Regex("[ \t]+") to " ",
    )

    private fun inlinePlain(s: String): String =
        INLINE.fold(s) { acc, (pattern, replacement) -> acc.replace(pattern, replacement) }.trim()

    private val RULE = Regex("""^(?:[-*_]\s*){3,}$""")
    private val HEADING = Regex("""^#{1,6}\s+(.*?)\s*#*$""")
    private val WHOLE_BOLD = Regex("""^(?:\*\*|__)([^*_]+?)(?:\*\*|__)[:.]?$""")
    private val LIST_ITEM = Regex("""^(?:[-*+]|\d+[.)])\s+(.*)$""")
    private val QUOTE = Regex("""^>\s?""")

    /**
     * Paragraphs as plain text. A heading, a fully bold line or a list item is
     * a block of its own; other consecutive lines join into one paragraph.
     */
    fun blocks(text: String?): List<Block> {
        val blocks = mutableListOf<Block>()
        val paragraph = mutableListOf<String>()
        fun add(raw: String, isHeading: Boolean) {
            inlinePlain(raw).takeIf { it.isNotEmpty() }?.let { blocks += Block(it, isHeading) }
        }
        fun flush() {
            add(paragraph.joinToString(" "), isHeading = false)
            paragraph.clear()
        }
        for (raw in stripLabels(text).split("\n")) {
            val line = raw.trim()
            val heading = HEADING.find(line) ?: WHOLE_BOLD.find(line)
            val item = LIST_ITEM.find(line)
            when {
                line.isEmpty() || RULE.matches(line) -> flush()
                heading != null -> { flush(); add(heading.groupValues[1], isHeading = true) }
                item != null -> { flush(); add(item.groupValues[1], isHeading = false) }
                else -> paragraph += line.replaceFirst(QUOTE, "")
            }
        }
        flush()
        return blocks
    }

    /** The blocks with a blank line between them. */
    fun plain(text: String?): String = blocks(text).joinToString("\n\n") { it.text }
}

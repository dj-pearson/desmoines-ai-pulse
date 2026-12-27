import SwiftUI

/// Stored copy as paragraphs, without the markdown marks and model labels some
/// rows carry. The web's PlainTextBlocks.
struct PlainTextBlocks: View {
    private let blocks: [AIText.Block]

    init(_ text: String) {
        blocks = AIText.blocks(text)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
                Text(block.text)
                    .font(block.isHeading ? .body.weight(.semibold) : .body)
                    .foregroundStyle(block.isHeading ? Color.primary : Color.secondary)
                    .lineSpacing(4)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

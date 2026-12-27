import SwiftUI
import UIKit

/// Opens Mail to support, or a sheet with the address when the phone has no
/// mail app set up. The row used to be a bare mailto link, which does nothing
/// at all there.
struct ContactSupportRow: View {
    @Environment(\.openURL) private var openURL
    @State private var showFallback = false

    var body: some View {
        Button {
            guard let url = URL(string: "mailto:\(Config.supportEmail)") else {
                showFallback = true
                return
            }
            openURL(url) { accepted in
                if !accepted { showFallback = true }
            }
        } label: {
            Label("Contact Support", systemImage: "envelope")
        }
        .sheet(isPresented: $showFallback) { ContactSupportSheet() }
    }
}

private struct ContactSupportSheet: View {
    @Environment(\.dismiss) private var dismiss
    @State private var copied = false

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Text(Config.supportEmail)
                        .textSelection(.enabled)
                    Button {
                        UIPasteboard.general.string = Config.supportEmail
                        copied = true
                        UIAccessibility.post(notification: .announcement, argument: "Address copied")
                    } label: {
                        Label(copied ? "Copied" : "Copy Address", systemImage: copied ? "checkmark" : "doc.on.doc")
                    }
                } footer: {
                    Text("This phone has no mail app set up. Write to us from anywhere you read email, or use the form.")
                }
                Section {
                    Link(destination: Config.siteURL.appendingPathComponent("contact")) {
                        Label("Open the Contact Form", systemImage: "safari")
                    }
                }
            }
            .navigationTitle("Contact Support")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
}

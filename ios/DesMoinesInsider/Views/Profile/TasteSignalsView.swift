import SwiftUI

/// The switch's companion link in Settings. Nothing at all until the server
/// can answer.
struct TasteSignalsLink: View {
    /// Closes Settings, which leaves the user on Profile, where interests are.
    let editInterests: () -> Void
    @State private var service = TasteSignalsService.shared

    var body: some View {
        Group {
            if service.isAvailable {
                NavigationLink {
                    TasteSignalsView(editInterests: editInterests)
                } label: {
                    Label("What Shapes Your Picks", systemImage: "slider.horizontal.3")
                }
            }
        }
    }
}

/// What For You is ranked by, one line per category, each removable.
struct TasteSignalsView: View {
    let editInterests: () -> Void
    @State private var service = TasteSignalsService.shared
    @State private var personalization = PersonalizationPreferenceService.shared
    @State private var auth = AuthService.shared
    @State private var showClearConfirmation = false
    @State private var toast: ToastMessage?

    private var interests: [String] {
        InterestCatalog.normalize(auth.currentProfile?.interests ?? [])
    }

    var body: some View {
        List {
            if personalization.enabled == false {
                personalizationOffSection
            }
            signalsSection
            interestsSection
        }
        .navigationTitle("What Shapes Your Picks")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            await service.load()
            if personalization.enabled == nil { await personalization.load() }
        }
        .refreshable { await service.load() }
        .confirmationDialog("Clear every signal?", isPresented: $showClearConfirmation, titleVisibility: .visible) {
            Button("Clear All", role: .destructive) {
                Task { await service.clearAll() }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("For You starts over from your interests and what's trending. Your saved events stay.")
        }
        .alert("Couldn't Remove", isPresented: .init(
            get: { service.errorMessage != nil },
            set: { if !$0 { service.clearError() } }
        )) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(service.errorMessage ?? "")
        }
        .toastOverlay(message: $toast)
    }

    private var personalizationOffSection: some View {
        Section {
            Toggle(isOn: Binding(
                get: { personalization.enabled ?? false },
                set: { newValue in
                    Task {
                        do {
                            try await personalization.setEnabled(newValue)
                        } catch {
                            toast = .error("Couldn't update your suggestions preference. Try again.")
                        }
                    }
                }
            )) {
                Label("Personalized Suggestions", systemImage: "sparkles")
            }
        } footer: {
            Text("This is off, so nothing below is being used. You see what's trending.")
        }
    }

    @ViewBuilder
    private var signalsSection: some View {
        if service.signals.isEmpty {
            Section("Your Activity") {
                switch service.state {
                case .loading:
                    HStack(spacing: 12) {
                        ProgressView()
                        Text("Loading your signals").foregroundStyle(.secondary)
                    }
                    .accessibilityElement(children: .combine)
                case .failed:
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Couldn't load your signals. Check your connection.")
                            .foregroundStyle(.secondary)
                        Button("Try Again") { Task { await service.load() } }
                            .font(.body.weight(.semibold))
                            .minHitTarget()
                    }
                case .loaded:
                    VStack(alignment: .leading, spacing: 4) {
                        Text("Nothing yet")
                        Text("Swipe on, open or save a few events and they show up here.")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                    .accessibilityElement(children: .combine)
                }
            }
        } else {
            Section {
                ForEach(service.signals) { signal in
                    row(signal)
                }
                Button("Clear All", role: .destructive) { showClearConfirmation = true }
                    .frame(minHeight: 44)
            } header: {
                Text("Your Activity")
            } footer: {
                Text("From the last 90 days. Removing a signal keeps your saved events. New activity counts again.")
            }
        }
    }

    private func row(_ signal: TasteSignal) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text(signal.sentence)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button("Remove") { Task { await service.remove(signal) } }
                .font(.subheadline)
                // Borderless, or a tap anywhere on the row would remove it.
                .buttonStyle(.borderless)
                .minHitTarget()
                .accessibilityLabel("Remove \(signal.name)")
        }
        .swipeActions(edge: .trailing) {
            Button("Remove", role: .destructive) { Task { await service.remove(signal) } }
        }
    }

    private var interestsSection: some View {
        Section {
            if interests.isEmpty {
                Text("None picked").foregroundStyle(.secondary)
            } else {
                Text(interests.map { InterestCatalog.label(for: $0) }.joined(separator: ", "))
            }
            Button {
                editInterests()
            } label: {
                Label("Edit Interests", systemImage: "pencil")
            }
        } header: {
            Text("Your Interests")
        } footer: {
            Text("The ones you picked in your profile.")
        }
    }
}

#Preview {
    NavigationStack { TasteSignalsView(editInterests: {}) }
}

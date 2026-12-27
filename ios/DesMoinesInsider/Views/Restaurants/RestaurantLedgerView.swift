import SwiftUI

/// Pages Dining pushes that are not a restaurant.
enum DiningRoute: Hashable {
    case openingsAndClosings
}

/// Openings and closings in Dining: what happened in the past year by month,
/// then what is on the way. Each row has its date, what the date means and
/// where it came from.
struct RestaurantLedgerView: View {
    @Bindable var viewModel: RestaurantLedgerViewModel

    @State private var hasStarted = false
    @State private var isAreaPresented = false
    /// The entry whose restaurant is being fetched.
    @State private var openingEntryID: String?
    @State private var restaurant: Restaurant?
    @State private var toast: ToastMessage?
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                content
            }
            .padding(.horizontal)
            .padding(.bottom, 24)
            // A readable column on iPad.
            .frame(maxWidth: 720)
            .frame(maxWidth: .infinity)
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            StickyFilterBar {
                filters.padding(.horizontal, 14)
            }
        }
        .navigationTitle("Openings and closings")
        .navigationBarTitleDisplayMode(.inline)
        .navigationDestination(item: $restaurant) { RestaurantDetailView(restaurant: $0) }
        .refreshable {
            let succeeded = await viewModel.load()
            viewModel.markSeen()
            UINotificationFeedbackGenerator().notificationOccurred(succeeded ? .success : .error)
        }
        .reloadOnReconnect(if: viewModel.needsReload) {
            await viewModel.load()
            viewModel.markSeen()
        }
        .task {
            // Runs again on the way back from a restaurant, which is the same
            // visit: the filters and the "New" labels stay.
            if !hasStarted {
                hasStarted = true
                viewModel.startVisit()
            }
            await viewModel.loadIfNeeded()
            viewModel.markSeen()
        }
        .toastOverlay(message: $toast)
    }

    // MARK: - Filters

    /// A segmented control does not grow with the text, so the largest sizes
    /// get a menu.
    private var filters: some View {
        VStack(alignment: .leading, spacing: 4) {
            if typeSize.isAccessibilitySize {
                kindPicker.pickerStyle(.menu)
            } else {
                kindPicker.pickerStyle(.segmented)
            }
            areaPill
        }
    }

    private var kindPicker: some View {
        Picker("Show", selection: $viewModel.kind) {
            Text("All").tag(LedgerEntry.Kind?.none)
            ForEach(LedgerEntry.Kind.allCases) { kind in
                Text(kind.title).tag(LedgerEntry.Kind?.some(kind))
            }
        }
    }

    private var areaPill: some View {
        HStack(spacing: 8) {
            AreaFilterPill(selection: $viewModel.selectedAreas, isPresented: $isAreaPresented)
            if !viewModel.selectedAreas.isEmpty {
                Text(RestaurantLedgerViewModel.areaText(viewModel.selectedAreas))
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
        }
    }

    // MARK: - Content

    @ViewBuilder
    private var content: some View {
        if viewModel.entries.isEmpty, viewModel.isLoading || (!viewModel.hasLoaded && viewModel.errorMessage == nil) {
            skeleton
        } else if viewModel.entries.isEmpty, let error = viewModel.errorMessage {
            ErrorStateView(message: error) { reload() }
                .padding(.top, 40)
        } else {
            notes
            followControl
            if viewModel.sections.isEmpty {
                EmptyStateView(
                    icon: "fork.knife",
                    title: "Nothing here",
                    message: viewModel.emptyText,
                    actionTitle: viewModel.isFiltered ? "Show everything" : nil,
                    action: { viewModel.clearFilters() }
                )
                .padding(.top, 24)
            } else {
                ForEach(viewModel.sections) { section in
                    Text(section.title)
                        .font(.title3.bold())
                        .accessibilityAddTraits(.isHeader)
                        .padding(.top, 24)
                        .padding(.bottom, 4)
                    ForEach(section.entries) { entry in
                        LedgerRow(
                            entry: entry,
                            isNew: viewModel.newThisVisit.contains(entry.id),
                            isOpening: openingEntryID == entry.id,
                            onOpen: { Task { await open(entry) } }
                        )
                        if entry.id != section.entries.last?.id { Divider() }
                    }
                }
            }
        }
    }

    private var skeleton: some View {
        VStack(alignment: .leading, spacing: 28) {
            ForEach(0..<6, id: \.self) { _ in
                VStack(alignment: .leading, spacing: 8) {
                    Skeleton.bar(width: 180)
                    Skeleton.bar(width: 130, height: 12)
                }
            }
        }
        .padding(.top, 20)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Loading openings and closings")
    }

    @ViewBuilder
    private var notes: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let saved = viewModel.savedCopyDate {
                Text(RestaurantsViewModel.savedCopyText(savedAt: saved, now: .now))
            }
            if viewModel.errorMessage != nil {
                HStack(spacing: 8) {
                    Text("Couldn't update.")
                    Button("Retry") { reload() }
                        .font(.caption.weight(.semibold))
                        .minHitTarget()
                        .accessibilityLabel("Retry updating openings and closings")
                }
            }
            Text("The past 12 months, and what's announced. A closing is dated by the day it was marked, which can be after the last day of service.")
        }
        .font(.caption)
        .foregroundStyle(.secondary)
        .padding(.top, 12)
    }

    private var followControl: some View {
        VStack(alignment: .leading, spacing: 2) {
            Button {
                UIImpactFeedbackGenerator(style: .light).impactOccurred()
                viewModel.toggleFollow()
            } label: {
                Label {
                    Text(viewModel.followButtonText)
                        .foregroundStyle(.primary)
                } icon: {
                    // The accent marks the icon only; as small text it is
                    // about 2.8:1 on white.
                    Image(systemName: viewModel.isFollowingSelection ? "checkmark.circle.fill" : "plus.circle")
                        .foregroundStyle(Color.accentColor)
                }
                .font(.subheadline.weight(.semibold))
                .multilineTextAlignment(.leading)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHint(viewModel.isFollowingSelection ? "Stops following" : "")
            Text(viewModel.followNote)
                .font(.caption)
                .foregroundStyle(.secondary)
        }
        .padding(.top, 4)
    }

    // MARK: - Actions

    private func reload() {
        Task {
            await viewModel.load()
            viewModel.markSeen()
        }
    }

    /// The ledger row is not enough for the detail page, which would look like
    /// a place with no phone and no hours, so the full one is fetched first.
    private func open(_ entry: LedgerEntry) async {
        guard let id = entry.restaurantId, openingEntryID == nil else { return }
        openingEntryID = entry.id
        defer { openingEntryID = nil }
        do {
            restaurant = try await RestaurantsService.shared.fetchRestaurant(id: id)
        } catch {
            toast = .error("Couldn't open \(entry.name). Try again.")
        }
    }
}

// MARK: - Row

private struct LedgerRow: View {
    let entry: LedgerEntry
    let isNew: Bool
    let isOpening: Bool
    let onOpen: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if entry.restaurantId == nil {
                summary
            } else {
                Button(action: onOpen) { summary }
                    .buttonStyle(.plain)
                    .accessibilityHint("Opens the restaurant")
            }
            source.padding(.leading, 34)
        }
        .padding(.top, 10)
        .padding(.bottom, entry.sourceLink == nil ? 12 : 0)
    }

    private var summary: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: icon.name)
                .font(.body)
                .foregroundStyle(icon.tint)
                .frame(width: 24)
                .padding(.top, 1)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(entry.name)
                    .font(.subheadline.weight(.semibold))
                Text(entry.dateText(at: .now))
                    .font(.subheadline)
                if let detail = entry.detailText {
                    Text(detail)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                if isNew {
                    Text("New since you last looked")
                        .font(.caption.weight(.semibold))
                }
            }
            Spacer(minLength: 0)
            if isOpening {
                ProgressView()
            } else if entry.restaurantId != nil {
                Image(systemName: "chevron.right")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .padding(.top, 4)
                    .accessibilityHidden(true)
            }
        }
        .multilineTextAlignment(.leading)
        .frame(minHeight: 44, alignment: .top)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder
    private var source: some View {
        if let url = entry.sourceLink {
            Link(destination: url) {
                Text(entry.sourceText)
                    .font(.caption)
                    .underline()
                    .foregroundStyle(.secondary)
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel("\(entry.sourceText), about \(entry.name)")
        } else {
            Text(entry.sourceText)
                .font(.caption)
                .foregroundStyle(.secondary)
        }
    }

    private var icon: (name: String, tint: Color) {
        switch entry.kind {
        case .opened: return ("sparkles", .orange)
        case .closed: return ("xmark.octagon", .red)
        case .announced: return ("calendar", .orange)
        }
    }
}

// MARK: - Row in Dining

/// The way in from Dining. Says what is new when an area is followed.
struct RestaurantLedgerLink: View {
    let viewModel: RestaurantLedgerViewModel

    var body: some View {
        if !viewModel.isUnavailable {
            NavigationLink(value: DiningRoute.openingsAndClosings) {
                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Openings and closings")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(.primary)
                        Text(viewModel.diningRowText)
                            .font(.caption)
                            .fontWeight(viewModel.newCount > 0 ? .semibold : .regular)
                            .foregroundStyle(viewModel.newCount > 0 ? .primary : .secondary)
                    }
                    .multilineTextAlignment(.leading)
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.right")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .accessibilityHidden(true)
                }
                .padding(12)
                .frame(minHeight: 44)
                .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 12))
                .contentShape(Rectangle())
                .accessibilityElement(children: .combine)
            }
            .buttonStyle(.plain)
        }
    }
}

/// Registers the page with Dining's stack and, only for someone who follows an
/// area, checks what is new when Dining appears or the app comes back.
struct RestaurantLedgerRoute: ViewModifier {
    let viewModel: RestaurantLedgerViewModel
    @Environment(\.scenePhase) private var scenePhase

    func body(content: Content) -> some View {
        content
            .navigationDestination(for: DiningRoute.self) { route in
                switch route {
                case .openingsAndClosings: RestaurantLedgerView(viewModel: viewModel)
                }
            }
            .task { await check() }
            .onChange(of: scenePhase) { _, phase in
                if phase == .active { Task { await check() } }
            }
    }

    private func check() async {
        guard viewModel.isFollowing else { return }
        await viewModel.loadIfNeeded()
    }
}

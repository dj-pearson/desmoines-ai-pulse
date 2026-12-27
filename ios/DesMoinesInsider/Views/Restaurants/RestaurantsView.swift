import SwiftUI

/// Restaurants listing with smart presets, inline filter pills, and sorting.
struct RestaurantsView: View {
    @State private var viewModel = RestaurantsViewModel()
    @State private var ledger = RestaurantLedgerViewModel()
    @State private var toast: ToastMessage?
    @State private var showScrollToTop = false
    @State private var showDiscover = false
    /// Restaurant landing links staged by MainTabView (IOS-AUDIT-FEAT-043).
    @State private var deepLink = DeepLinkHandler.shared
    @State private var network = NetworkMonitor.shared
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        NavigationStack {
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(spacing: 14) {
                        Color.clear.frame(height: 0).id("top")

                        // Smart Presets — one-tap filter combos
                        RestaurantSmartPresets(viewModel: viewModel)

                        if viewModel.searchText.isEmpty {
                            RestaurantLedgerLink(viewModel: ledger)
                        }

                        // No ad above the results: Dining opened on an ad before
                        // any restaurant. The in-feed slots below remain
                        // (IOS-DD-MONETIZATION-09).

                        // Stale-data error note (we have data but a refresh failed).
                        if let error = viewModel.errorMessage, !viewModel.restaurants.isEmpty {
                            errorBanner(viewModel.lastFetchFailed ? Self.couldNotUpdateText : error)
                        }

                        listNotes

                        RestaurantDishMatches(
                            matches: viewModel.dishes(at: .now),
                            failed: viewModel.dishSearchFailed,
                            now: .now,
                            onRetry: { viewModel.retryDishSearch() }
                        )

                        // A search with no exact hits shows close matches
                        // (IOS-DD-RESTAURANTS-13).
                        if viewModel.isFuzzyFallback {
                            Text("No exact matches for \"\(viewModel.searchText)\". Showing close matches.")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }

                        // Content
                        // A change still being fetched over an empty list is
                        // not "no restaurants" yet.
                        if viewModel.isLoading || (viewModel.isRefiltering && viewModel.restaurants.isEmpty) {
                            ForEach(0..<4, id: \.self) { _ in
                                RestaurantCardSkeleton()
                            }
                        } else if let error = viewModel.errorMessage, viewModel.restaurants.isEmpty {
                            ErrorStateView(message: error) {
                                Task { await viewModel.refresh() }
                            }
                            .padding(.top, 40)
                        } else if viewModel.restaurants.isEmpty && (viewModel.isLoadingMore || viewModel.isAutoFilling) {
                            // Open Now is still checking further pages; "No
                            // Restaurants Found" here would be premature
                            // (IOS-DD-RESTAURANTS-04).
                            HStack(spacing: 10) {
                                ProgressView()
                                Text("Checking more restaurants...")
                                    .font(.subheadline)
                                    .foregroundStyle(.secondary)
                            }
                            .frame(maxWidth: .infinity)
                            .padding(.top, 40)
                        } else if viewModel.restaurants.isEmpty {
                            EmptyStateView(
                                icon: "fork.knife",
                                title: "No Restaurants Found",
                                // A search with no filters set produced
                                // activeFilterCount == 0, so the reset button was
                                // hidden - the one state where the user most needs
                                // it, because the thing to undo is the text they
                                // typed (IOS-AUDIT-UX-055). clearFilters() already
                                // clears searchText; only the condition was wrong.
                                message: viewModel.searchText.isEmpty
                                    ? "Try adjusting your filters."
                                    : "No matches for \"\(viewModel.searchText)\". Try a different search or clear your filters.",
                                actionTitle: (viewModel.activeFilterCount > 0 || !viewModel.searchText.isEmpty)
                                    ? "Clear Search & Filters"
                                    : nil,
                                action: { viewModel.clearFilters() }
                            )
                            .padding(.top, 40)
                        } else {
                            LazyVStack(spacing: 12) {
                                ForEach(Array(viewModel.arrangedRestaurants.enumerated()), id: \.element.id) { index, restaurant in
                                    NavigationLink(value: restaurant) {
                                        RestaurantCardView(restaurant: restaurant, toast: $toast)
                                    }
                                    .buttonStyle(.pressableCard)
                                    .entranceAnimation(index: index)
                                    .onAppear {
                                        if restaurant.isActivelySponsored {
                                            AdTrackingService.shared.logSponsoredImpression(listingType: "restaurant", listingId: restaurant.id)
                                        }
                                    }
                                    .simultaneousGesture(TapGesture().onEnded {
                                        if restaurant.isActivelySponsored {
                                            AdTrackingService.shared.logSponsoredClick(listingType: "restaurant", listingId: restaurant.id)
                                        }
                                    })
                                    .onAppear {
                                        // Owned by the view model so a reset
                                        // can cancel it (IOS-DD-RESTAURANTS-02).
                                        viewModel.loadMoreIfNeeded(currentItem: restaurant)
                                    }

                                    // Native in-feed ad card at deterministic
                                    // indices (IOS-ADS-012); hidden for subscribers.
                                    if shouldInsertInFeedAd(after: index) {
                                        AdSlot(.feed)
                                    }
                                }

                                if viewModel.isLoadingMore {
                                    ProgressView()
                                        .frame(maxWidth: .infinity)
                                        .padding()
                                }
                            }
                            // The rows are the previous filters' results.
                            .opacity(viewModel.isRefiltering ? 0.5 : 1)
                            .animation(.easeInOut(duration: 0.15), value: viewModel.isRefiltering)
                            // A readable column on iPad (IOS-DD-RESTAURANTS-12).
                            .frame(maxWidth: 720)
                            .frame(maxWidth: .infinity)
                        }
                    }
                    .padding(.horizontal)
                    .trackScrollOffset(showScrollToTop: $showScrollToTop)
                }
                .scrollOffsetCoordinateSpace()
                .overlay(alignment: .bottomTrailing) {
                    ScrollToTopButton(isVisible: showScrollToTop) {
                        withAnimation { proxy.scrollTo("top") }
                    }
                }
                // Sticky filter pills + active chips pinned under the nav title
                // (IOS-IA-004) so the user can edit/clear filters without
                // scrolling back to the top.
                .safeAreaInset(edge: .top, spacing: 0) {
                    StickyFilterBar {
                        RestaurantInlineFilters(viewModel: viewModel)
                            .padding(.horizontal, 14)
                        if viewModel.activeFilterCount > 0 {
                            activeChips.padding(.horizontal, 14)
                        }
                    }
                }
            } // ScrollViewReader
            .refreshable {
                let succeeded = await viewModel.refresh()
                if succeeded {
                    UINotificationFeedbackGenerator().notificationOccurred(.success)
                } else {
                    UINotificationFeedbackGenerator().notificationOccurred(.error)
                }
            }
            .reloadOnReconnect(if: viewModel.needsReloadOnReconnect) { await viewModel.reloadAfterReconnect() }
            .navigationTitle("Dining")
            .searchable(
                text: $viewModel.searchText,
                placement: .navigationBarDrawer(displayMode: .always),
                prompt: "Search restaurants"
            )
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button {
                        UIImpactFeedbackGenerator(style: .light).impactOccurred()
                        showDiscover = true
                    } label: {
                        Label(swipeButtonLabel, systemImage: "rectangle.stack.fill")
                            .font(.subheadline.weight(.semibold))
                    }
                    .accessibilityLabel("Swipe through these restaurants")
                }
                if viewModel.activeFilterCount > 0 {
                    ToolbarItem(placement: .topBarTrailing) {
                        filterToolbarButton
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    sortMenu
                }
            }
            .fullScreenCover(isPresented: $showDiscover) {
                DiscoverView(
                    initialFilter: viewModel.discoverFilter,
                    initialMode: .restaurants,
                    lockMode: viewModel.activeFilterCount > 0,
                    onClose: { showDiscover = false }
                )
            }
            .navigationDestination(for: Restaurant.self) { restaurant in
                RestaurantDetailView(restaurant: restaurant)
            }
            .task {
                // A landing link that opened this tab for the first time is
                // applied before the first load, so it fetches its own list.
                applyPendingLink()
                await viewModel.loadInitialData()
            }
            .modifier(DiningUpdates(viewModel: viewModel))
            .modifier(RestaurantLedgerRoute(viewModel: ledger))
            .onChange(of: deepLink.pendingRestaurantLink) { _, _ in
                applyPendingLink()
            }
            // Open Now is evaluated against the clock; a list filtered before
            // the app went to the background is stale when it returns.
            .onChange(of: scenePhase) { _, phase in
                if phase == .active { viewModel.reevaluateClientFilters() }
            }
            .toastOverlay(message: $toast)
        }
    }

    // MARK: - Swipe entry

    /// Toolbar button label adapts so users see exactly what swipe deck
    /// they're about to enter — "Swipe Italian" reads better than "Swipe".
    private var swipeButtonLabel: String {
        if viewModel.selectedCuisines.count == 1, let only = viewModel.selectedCuisines.first {
            return "Swipe \(only)"
        }
        if viewModel.activeFilterCount > 0 {
            return "Swipe these"
        }
        return "Swipe"
    }

    private func applyPendingLink() {
        guard let link = deepLink.consumeRestaurantLink() else { return }
        viewModel.applyLink(link)
    }

    // MARK: - Filter Entry Point (IOS-AUDIT-UX-007)

    /// Filter glyph in the toolbar with a count badge so the number of active
    /// filters is visible without scrolling to the sticky filter bar. It opens
    /// a menu with an explicit Clear (IOS-DD-RESTAURANTS-08): a single tap on
    /// a filter icon used to wipe every filter, search and sort included.
    private var filterToolbarButton: some View {
        let n = viewModel.activeFilterCount
        return Menu {
            Button(role: .destructive) {
                UIImpactFeedbackGenerator(style: .light).impactOccurred()
                viewModel.clearFilters()
                toast = .info("Filters cleared", icon: "line.3.horizontal.decrease.circle")
            } label: {
                Label("Clear \(n) filter\(n == 1 ? "" : "s")", systemImage: "xmark.circle")
            }
        } label: {
            Image(systemName: "line.3.horizontal.decrease.circle")
                .overlay(alignment: .topTrailing) {
                    FilterCountBadge(count: n)
                }
        }
        .accessibilityLabel("\(n) filters active")
        .accessibilityHint("Opens a menu to clear them")
    }

    // MARK: - Sort Menu (in toolbar)

    private var sortMenu: some View {
        Menu {
            ForEach(RestaurantSortOption.allCases) { option in
                Button {
                    UIImpactFeedbackGenerator(style: .light).impactOccurred()
                    // Re-picking the sort a preset already applied is not a
                    // change, and used to drop the preset highlight anyway - so
                    // the chip went grey while every filter it set stayed on
                    // (IOS-AUDIT-UX-055). A DIFFERENT sort does invalidate the
                    // preset, because presets set sortBy too.
                    guard viewModel.sortBy != option else { return }
                    viewModel.sortBy = option
                    viewModel.activePreset = nil
                } label: {
                    if viewModel.sortBy == option {
                        Label(option.rawValue, systemImage: "checkmark")
                    } else {
                        Text(option.rawValue)
                    }
                }
            }
        } label: {
            HStack(spacing: 4) {
                Image(systemName: "arrow.up.arrow.down")
                    .font(.system(size: 14, weight: .semibold))
                Text(viewModel.sortBy.rawValue)
                    .font(.subheadline.weight(.medium))
            }
        }
        .accessibilityLabel("Sort: \(viewModel.sortBy.rawValue)")
    }

    // MARK: - Active Filter Chips

    private var activeChips: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                Text(viewModel.isRefiltering ? "Updating..." : viewModel.resultCountText)
                    .font(.caption.weight(.medium))
                    .foregroundStyle(.secondary)

                if viewModel.showOpenNowOnly {
                    FilterChipView(text: "Open Now", icon: "clock.fill", tint: .green) {
                        viewModel.showOpenNowOnly = false
                    }
                }
                if viewModel.newOpeningsOnly {
                    FilterChipView(text: RestaurantFilterLabel.newOpenings, icon: "sparkles", tint: .orange) {
                        viewModel.newOpeningsOnly = false
                    }
                }
                // Only sponsored rows are featured now (IOS-DD-RESTAURANTS-08).
                if viewModel.featuredOnly {
                    FilterChipView(text: RestaurantFilterLabel.sponsored, icon: "megaphone", tint: .orange) {
                        viewModel.featuredOnly = false
                    }
                }
                if viewModel.minRating > 0 {
                    FilterChipView(text: RestaurantFilterLabel.rating(viewModel.minRating), icon: "star.fill", tint: .yellow) {
                        viewModel.minRating = 0
                    }
                }
                ForEach(Array(viewModel.selectedCuisines).sorted(), id: \.self) { cuisine in
                    FilterChipView(text: cuisine, icon: "fork.knife") {
                        viewModel.selectedCuisines.remove(cuisine)
                    }
                }
                ForEach(Array(viewModel.selectedPriceRanges).sorted(), id: \.self) { price in
                    FilterChipView(text: price, icon: "dollarsign.circle") {
                        viewModel.selectedPriceRanges.remove(price)
                    }
                }
                ForEach(Array(viewModel.selectedLocations).sorted(), id: \.self) { loc in
                    FilterChipView(text: loc, icon: "mappin.and.ellipse") {
                        viewModel.selectedLocations.remove(loc)
                    }
                }
                ForEach(Array(viewModel.selectedDietary).sorted(), id: \.self) { diet in
                    FilterChipView(text: RestaurantFilterLabel.dietary(diet), icon: "leaf.fill") {
                        viewModel.selectedDietary.remove(diet)
                    }
                }

                Button("Clear all") {
                    UIImpactFeedbackGenerator(style: .light).impactOccurred()
                    viewModel.clearFilters()
                }
                .font(.caption.weight(.semibold))
                .foregroundStyle(.red)
                .padding(.horizontal, 4)
            }
            .padding(.vertical, 2)
        }
    }

    // MARK: - Notes above the list

    static let couldNotUpdateText = "Couldn't update. Showing earlier results."

    /// How old the rows are, whether they are changing, and anything the
    /// chosen filter or sort cannot promise.
    @ViewBuilder
    private var listNotes: some View {
        if viewModel.servedFromStaleCache, let saved = viewModel.savedCopyDate {
            note(RestaurantsViewModel.savedCopyText(savedAt: saved, now: .now),
                 icon: network.isConnected ? "clock.arrow.circlepath" : "wifi.slash")
        }
        if viewModel.isFindingLocation {
            HStack(spacing: 8) {
                ProgressView()
                Text("Finding you...")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                Spacer(minLength: 0)
            }
            .accessibilityElement(children: .combine)
        } else if viewModel.activeFilterCount == 0, !viewModel.restaurants.isEmpty,
                  viewModel.isRefiltering || viewModel.sortBy == .nearest {
            // The chip row that carries the count is hidden with no filters.
            note(viewModel.isRefiltering ? "Updating..." : viewModel.resultCountText, icon: nil)
        }
        if let notice = viewModel.locationNotice {
            VStack(alignment: .leading, spacing: 0) {
                note(notice, icon: "location.slash")
                Button("Choose an area") { viewModel.isAreaFilterPresented = true }
                    .font(.subheadline.weight(.semibold))
                    .minHitTarget()
            }
        }
        if viewModel.showOpenNowOnly, let holiday = HoursTrust.openNowNotice(at: .now) {
            note(holiday, icon: "calendar.badge.exclamationmark")
        }
    }

    private func note(_ text: String, icon: String?) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            if let icon {
                Image(systemName: icon)
                    .accessibilityHidden(true)
            }
            Text(text)
            Spacer(minLength: 0)
        }
        .font(.caption)
        .foregroundStyle(.secondary)
        .accessibilityElement(children: .combine)
    }

    // MARK: - Error Banner

    private func errorBanner(_ error: String) -> some View {
        HStack(spacing: 10) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(.yellow)
            Text(error)
                .font(.caption)
                .foregroundStyle(.secondary)
                .lineLimit(2)
            Spacer()
            Button {
                Task { await viewModel.refresh() }
            } label: {
                Text("Retry")
                    .font(.caption.bold())
                    .foregroundStyle(Color.accentColor)
            }
        }
        .padding(12)
        .background(Color(.systemGray6), in: RoundedRectangle(cornerRadius: 10))
    }

    /// Native in-feed ad cadence (IOS-ADS-012), driven by the central AdConfig.
    private func shouldInsertInFeedAd(after index: Int) -> Bool {
        let position = index + 1
        guard position >= AdConfig.inFeedFirstSlot else { return false }
        return (position - AdConfig.inFeedFirstSlot) % AdConfig.inFeedInterval == 0
    }
}

// MARK: - Location and announcements

/// Takes a fix for the card distances and tells VoiceOver when a filter
/// change has landed. Apart from the body so that stays quick to type-check.
private struct DiningUpdates: ViewModifier {
    let viewModel: RestaurantsViewModel

    func body(content: Content) -> some View {
        content
            // Only with permission already given, so opening Dining never
            // prompts. Card distances used to depend on which other tab had
            // been opened first.
            .task {
                let location = LocationService.shared
                if LocationService.isAuthorized(location.authorizationStatus) {
                    _ = try? await location.getCurrentLocation()
                }
            }
            .onChange(of: viewModel.isRefiltering) { was, isRefiltering in
                guard was, !isRefiltering else { return }
                AccessibilityNotification.Announcement(
                    viewModel.lastFetchFailed ? RestaurantsView.couldNotUpdateText : viewModel.resultCountText
                ).post()
            }
            .onChange(of: viewModel.locationNotice) { _, notice in
                if let notice { AccessibilityNotification.Announcement(notice).post() }
            }
    }
}

// MARK: - Filter Count Badge (IOS-AUDIT-UX-007)

/// Small numeric badge overlaid on a filter toolbar button. Renders nothing
/// when `count` is zero. Shared by the Dining, Explore, and Events filter
/// entry points so the active-filter count is visible at the toolbar.
struct FilterCountBadge: View {
    let count: Int

    var body: some View {
        if count > 0 {
            Text("\(count)")
                .font(.system(size: 10, weight: .bold))
                .foregroundStyle(.white)
                .frame(minWidth: 15, minHeight: 15)
                .padding(.horizontal, 2)
                .background(Color.red, in: Capsule())
                .alignmentGuide(.top) { $0[.bottom] - $0.height * 0.5 }
                .alignmentGuide(.trailing) { $0[.leading] + $0.width * 0.5 }
                .accessibilityHidden(true)
        }
    }
}

// MARK: - Skeleton

/// IOS-IA-003: delegates to the unified `ContentCardSkeleton` (`.listRow`) so
/// the loading shape matches the restaurant `.listRow` card exactly.
private struct RestaurantCardSkeleton: View {
    var body: some View {
        ContentCardSkeleton(.listRow)
    }
}

#Preview {
    RestaurantsView()
}

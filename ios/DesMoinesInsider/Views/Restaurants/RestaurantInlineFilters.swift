import SwiftUI

/// Always-visible horizontal row of filter pills. Each pill opens a focused
/// popover for just that one filter — no giant sheet, no hidden sections.
/// Mirrors the web app's RestaurantInlineFilters.
struct RestaurantInlineFilters: View {
    @Bindable var viewModel: RestaurantsViewModel

    private static let areaPillID = "area-pill"

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    CuisinePill(viewModel: viewModel)
                    PricePill(viewModel: viewModel)
                    AreaFilterPill(
                        selection: $viewModel.selectedLocations,
                        isPresented: $viewModel.isAreaFilterPresented
                    )
                    .id(Self.areaPillID)
                    RatingPill(viewModel: viewModel)
                    DietaryPill(viewModel: viewModel)
                    MorePill(viewModel: viewModel)
                }
                .padding(.horizontal, 2)
                .padding(.vertical, 4)
            }
            // The location notice opens this pill from outside the row, which
            // may be scrolled past it.
            .onChange(of: viewModel.isAreaFilterPresented) { _, isPresented in
                if isPresented { proxy.scrollTo(Self.areaPillID) }
            }
        }
    }
}

// MARK: - Shared Pill Styling

private struct FilterPillLabel: View {
    let title: String
    let systemImage: String
    let isActive: Bool
    var badgeCount: Int = 0

    var body: some View {
        HStack(spacing: 5) {
            Image(systemName: systemImage).font(.caption2)
            Text(title).font(.subheadline.weight(.medium))
            if badgeCount > 0 {
                Text("\(badgeCount)")
                    .font(.system(size: 10, weight: .bold))
                    .foregroundStyle(.white)
                    .frame(minWidth: 16, minHeight: 16)
                    .padding(.horizontal, 3)
                    .background(Color.white.opacity(0.25), in: Capsule())
            }
            Image(systemName: "chevron.down").font(.system(size: 9, weight: .bold))
                .accessibilityHidden(true)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(isActive ? Color.accentColor : Color(.systemGray6))
        .foregroundStyle(isActive ? .white : .primary)
        .clipShape(Capsule())
        // The capsule keeps its look; the touch area is 44pt tall.
        .frame(minHeight: 44)
        .contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(title)
        .accessibilityValue(badgeCount > 0 ? "\(badgeCount) selected" : (isActive ? "On" : ""))
    }
}

/// A chip grid with a filter field, for lists too long to show at once.
///
/// Cuisine and Area both did `prefix(40)` with no indication anything had been
/// dropped. Measured against production: 69 cuisines and 456 distinct areas, so
/// the Area popover was showing under 9% of what exists and a user looking for
/// a neighborhood late in the alphabet had no way to reach it and no way to know
/// it was there (IOS-AUDIT-UX-055).
///
/// The cap stays - a 456-chip popover is not usable either - but it now applies
/// to what MATCHES, and the footer says how many were not shown.
private struct SearchableChipGrid: View {
    let items: [String]
    let isSelected: (String) -> Bool
    let onTap: (String) -> Void

    /// Above this, typing is faster than scanning.
    private static let searchThreshold = 12
    private static let visibleLimit = 40

    @State private var query = ""

    private var matches: [String] {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return items }
        return items.filter { $0.localizedCaseInsensitiveContains(trimmed) }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if items.count > Self.searchThreshold {
                TextField("Search", text: $query)
                    .textFieldStyle(.roundedBorder)
                    .autocorrectionDisabled()
                    .textInputAutocapitalization(.never)
            }

            FlowChipGrid(items: Array(matches.prefix(Self.visibleLimit))) { item in
                isSelected(item)
            } onTap: { item in
                onTap(item)
            }

            if matches.isEmpty {
                Text("No matches for \(query)")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            } else if matches.count > Self.visibleLimit {
                // Says what is hidden instead of hiding it silently.
                Text("\(matches.count - Self.visibleLimit) more - keep typing to narrow")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
        }
    }
}

// MARK: - Cuisine Pill

private struct CuisinePill: View {
    @Bindable var viewModel: RestaurantsViewModel
    @State private var showPopover = false

    var body: some View {
        Button {
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            showPopover = true
        } label: {
            FilterPillLabel(
                title: "Cuisine",
                systemImage: "fork.knife",
                isActive: !viewModel.selectedCuisines.isEmpty,
                badgeCount: viewModel.selectedCuisines.count
            )
        }
        .buttonStyle(.plain)
        .popover(isPresented: $showPopover, attachmentAnchor: .point(.bottom), arrowEdge: .top) {
            PopoverList(title: "Cuisine", hasSelection: !viewModel.selectedCuisines.isEmpty) {
                viewModel.selectedCuisines = []
            } content: {
                switch viewModel.cuisineState {
                case .loading:
                    ProgressView("Loading cuisines...")
                        .font(.caption)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 12)
                case .failed:
                    HStack(spacing: 8) {
                        Text("Couldn't load cuisines")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                        Spacer(minLength: 0)
                        Button("Retry") { Task { await viewModel.loadCuisines() } }
                            .font(.subheadline.weight(.semibold))
                            .minHitTarget()
                            .accessibilityLabel("Retry loading cuisines")
                    }
                case .loaded:
                    cuisineGrid
                }
            }
            .presentationCompactAdaptation(.popover)
        }
    }

    private var cuisineGrid: some View {
        SearchableChipGrid(items: viewModel.availableCuisines) { item in
            viewModel.selectedCuisines.contains(item)
        } onTap: { item in
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            if viewModel.selectedCuisines.contains(item) {
                viewModel.selectedCuisines.remove(item)
            } else {
                viewModel.selectedCuisines.insert(item)
            }
        }
    }
}

// MARK: - Price Pill

private struct PricePill: View {
    @Bindable var viewModel: RestaurantsViewModel
    @State private var showPopover = false

    var body: some View {
        Button {
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            showPopover = true
        } label: {
            FilterPillLabel(
                title: "Price",
                systemImage: "dollarsign.circle",
                isActive: !viewModel.selectedPriceRanges.isEmpty,
                badgeCount: viewModel.selectedPriceRanges.count
            )
        }
        .buttonStyle(.plain)
        .popover(isPresented: $showPopover, attachmentAnchor: .point(.bottom), arrowEdge: .top) {
            PopoverList(title: "Price Range", hasSelection: !viewModel.selectedPriceRanges.isEmpty) {
                viewModel.selectedPriceRanges = []
            } content: {
                VStack(spacing: 8) {
                    ForEach(PriceRange.allCases) { range in
                        let selected = viewModel.selectedPriceRanges.contains(range.rawValue)
                        Button {
                            UIImpactFeedbackGenerator(style: .light).impactOccurred()
                            if selected {
                                viewModel.selectedPriceRanges.remove(range.rawValue)
                            } else {
                                viewModel.selectedPriceRanges.insert(range.rawValue)
                            }
                        } label: {
                            HStack {
                                Text(range.rawValue)
                                    .font(.system(size: 18, weight: .bold))
                                Text(range.displayName)
                                    .font(.subheadline)
                                Spacer()
                                if selected {
                                    Image(systemName: "checkmark")
                                        .font(.caption.weight(.bold))
                                }
                            }
                            .padding(.horizontal, 12)
                            .padding(.vertical, 10)
                            .background(selected ? Color.accentColor : Color(.systemGray6))
                            .foregroundStyle(selected ? .white : .primary)
                            .clipShape(RoundedRectangle(cornerRadius: 10))
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
            .presentationCompactAdaptation(.popover)
        }
    }
}

// MARK: - Area Pill

/// Areas, not street addresses (IOS-DD-RESTAURANTS-05): this listed
/// filter_values('restaurant_location'), 456 addresses matched exactly.
/// LocationArea is the web's EVENT_AREAS. Shared with openings and closings.
struct AreaFilterPill: View {
    /// LocationArea raw values.
    @Binding var selection: Set<String>
    @Binding var isPresented: Bool

    var body: some View {
        Button {
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            isPresented = true
        } label: {
            FilterPillLabel(
                title: "Area",
                systemImage: "mappin.and.ellipse",
                isActive: !selection.isEmpty,
                badgeCount: selection.count
            )
        }
        .buttonStyle(.plain)
        .popover(isPresented: $isPresented, attachmentAnchor: .point(.bottom), arrowEdge: .top) {
            PopoverList(title: "Area", hasSelection: !selection.isEmpty) {
                selection = []
            } content: {
                FlowChipGrid(items: LocationArea.allCases.map(\.rawValue)) { item in
                    selection.contains(item)
                } onTap: { item in
                    UIImpactFeedbackGenerator(style: .light).impactOccurred()
                    if selection.contains(item) {
                        selection.remove(item)
                    } else {
                        selection.insert(item)
                    }
                }
            }
            .presentationCompactAdaptation(.popover)
        }
    }
}

// MARK: - Rating Pill

private struct RatingPill: View {
    @Bindable var viewModel: RestaurantsViewModel
    @State private var showPopover = false

    private var isActive: Bool { viewModel.minRating > 0 }

    var body: some View {
        Button {
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            showPopover = true
        } label: {
            FilterPillLabel(
                title: isActive ? "\(formatted(viewModel.minRating))★+" : "Rating",
                systemImage: "star.fill",
                isActive: isActive
            )
        }
        .buttonStyle(.plain)
        .popover(isPresented: $showPopover, attachmentAnchor: .point(.bottom), arrowEdge: .top) {
            PopoverList(title: "Minimum Rating", hasSelection: isActive) {
                viewModel.minRating = 0
            } content: {
                VStack(alignment: .leading, spacing: 12) {
                    // A grid of 44pt chips: the fixed HStack in a 280pt popover
                    // gave ~26pt targets that clipped at large text
                    // (IOS-DD-RESTAURANTS-10).
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 64))], spacing: 8) {
                        ForEach([0.0, 3.0, 3.5, 4.0, 4.5], id: \.self) { r in
                            let selected = viewModel.minRating == r
                            Button {
                                UIImpactFeedbackGenerator(style: .light).impactOccurred()
                                viewModel.minRating = r
                            } label: {
                                HStack(spacing: 3) {
                                    Image(systemName: "star.fill").font(.system(size: 10))
                                    Text(r == 0 ? "Any" : "\(formatted(r))+")
                                        .font(.caption.weight(.semibold))
                                }
                                .padding(.horizontal, 10)
                                .padding(.vertical, 6)
                                .frame(maxWidth: .infinity, minHeight: 44)
                                .background(selected ? Color.accentColor : Color(.systemGray6))
                                .foregroundStyle(selected ? .white : .primary)
                                .clipShape(Capsule())
                            }
                            .buttonStyle(.plain)
                            .accessibilityAddTraits(selected ? .isSelected : [])
                        }
                    }
                    // The slider had no readout, so a value between the quick
                    // picks - 2.5, say - was invisible: every chip showed
                    // unselected and nothing said what had been chosen
                    // (IOS-AUDIT-UX-055).
                    Text(viewModel.minRating == 0 ? "Any rating" : "\(formatted(viewModel.minRating))+ stars")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(viewModel.minRating == 0 ? Color.secondary : Color.accentColor)
                        .frame(maxWidth: .infinity, alignment: .center)
                        .accessibilityHidden(true)
                    Slider(
                        value: $viewModel.minRating,
                        in: 0...5,
                        step: 0.5
                    )
                    .accessibilityLabel("Minimum rating")
                    .accessibilityValue(viewModel.minRating == 0 ? "Any" : "\(formatted(viewModel.minRating)) stars and up")
                    HStack {
                        Text("Any").font(.caption2).foregroundStyle(.secondary)
                        Spacer()
                        Text("5★").font(.caption2).foregroundStyle(.secondary)
                    }
                }
            }
            .presentationCompactAdaptation(.popover)
        }
    }

    private func formatted(_ r: Double) -> String {
        r.truncatingRemainder(dividingBy: 1) == 0
            ? String(format: "%.0f", r)
            : String(format: "%.1f", r)
    }
}

// MARK: - Dietary Pill

private struct DietaryPill: View {
    @Bindable var viewModel: RestaurantsViewModel
    @State private var showPopover = false

    /// One per key of `RestaurantsService.dietaryKeywords`, in the web's
    /// DIETS order (iosDietaryParity.test.ts checks both).
    private static let options: [(key: String, label: String, emoji: String)] = [
        ("vegan",        "Vegan",        "🌱"),
        ("vegetarian",   "Vegetarian",   "🥬"),
        ("gluten-free",  "Gluten-Free",  "🌾"),
        ("keto",         "Keto",         "🥑"),
        ("halal",        "Halal",        "🍖"),
        ("kosher",       "Kosher",       "🍽️"),
    ]

    var body: some View {
        Button {
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            showPopover = true
        } label: {
            FilterPillLabel(
                title: "Dietary",
                systemImage: "leaf.fill",
                isActive: !viewModel.selectedDietary.isEmpty,
                badgeCount: viewModel.selectedDietary.count
            )
        }
        .buttonStyle(.plain)
        .popover(isPresented: $showPopover, attachmentAnchor: .point(.bottom), arrowEdge: .top) {
            PopoverList(title: "Dietary Preferences", hasSelection: !viewModel.selectedDietary.isEmpty) {
                viewModel.selectedDietary = []
            } content: {
                VStack(spacing: 6) {
                    ForEach(Self.options, id: \.key) { opt in
                        let selected = viewModel.selectedDietary.contains(opt.key)
                        Button {
                            UIImpactFeedbackGenerator(style: .light).impactOccurred()
                            if selected {
                                viewModel.selectedDietary.remove(opt.key)
                            } else {
                                viewModel.selectedDietary.insert(opt.key)
                            }
                        } label: {
                            HStack {
                                Text(opt.emoji)
                                Text(opt.label).font(.subheadline.weight(.medium))
                                Spacer()
                                if selected {
                                    Image(systemName: "checkmark")
                                        .font(.caption.weight(.bold))
                                }
                            }
                            .padding(.horizontal, 12)
                            .padding(.vertical, 10)
                            .background(selected ? Color.accentColor : Color(.systemGray6))
                            .foregroundStyle(selected ? .white : .primary)
                            .clipShape(RoundedRectangle(cornerRadius: 10))
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
            .presentationCompactAdaptation(.popover)
        }
    }
}

// MARK: - More Pill (Open Now)

private struct MorePill: View {
    @Bindable var viewModel: RestaurantsViewModel
    @State private var showPopover = false

    // "Featured Only - Editor's picks" is gone (IOS-DD-RESTAURANTS-08):
    // 20260902000004 left is_featured set only on sponsored rows, so the
    // toggle meant "paid" without saying so.
    private var count: Int {
        viewModel.showOpenNowOnly ? 1 : 0
    }

    var body: some View {
        Button {
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            showPopover = true
        } label: {
            FilterPillLabel(
                title: "More",
                systemImage: "slider.horizontal.3",
                isActive: count > 0,
                badgeCount: count
            )
        }
        .buttonStyle(.plain)
        .popover(isPresented: $showPopover, attachmentAnchor: .point(.bottom), arrowEdge: .top) {
            PopoverList(title: "More Options", hasSelection: count > 0) {
                viewModel.showOpenNowOnly = false
            } content: {
                VStack(spacing: 10) {
                    Toggle(isOn: $viewModel.showOpenNowOnly) {
                        Label {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("Open Now").font(.subheadline.weight(.medium))
                                Text("Currently serving").font(.caption2).foregroundStyle(.secondary)
                            }
                        } icon: {
                            Image(systemName: "clock.fill").foregroundStyle(.green)
                        }
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .background(Color(.systemGray6), in: RoundedRectangle(cornerRadius: 10))
                }
            }
            .presentationCompactAdaptation(.popover)
        }
    }
}

// MARK: - Popover Chrome

/// Consistent popover container with a title row and optional Clear button.
private struct PopoverList<Content: View>: View {
    let title: String
    let hasSelection: Bool
    let onClear: () -> Void
    @ViewBuilder let content: () -> Content
    /// Grows with Dynamic Type so large text is not clipped.
    @ScaledMetric private var width: CGFloat = 280

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(title).font(.subheadline.weight(.semibold))
                Spacer()
                if hasSelection {
                    Button("Clear", action: onClear)
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                }
            }
            content()
        }
        .padding(14)
        .frame(width: width)
        .frame(maxHeight: 420)
    }
}

// MARK: - Flow Chip Grid

/// Simple multi-line wrapping chip grid used by the Cuisine and Area popovers.
private struct FlowChipGrid: View {
    let items: [String]
    let isSelected: (String) -> Bool
    let onTap: (String) -> Void
    /// Grows with the text, so large sizes get one wide column rather than
    /// two of cut-off names.
    @ScaledMetric(relativeTo: .caption) private var columnWidth: CGFloat = 110

    var body: some View {
        ScrollView {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: min(columnWidth, 240)), spacing: 6)], alignment: .leading, spacing: 0) {
                ForEach(items, id: \.self) { item in
                    let selected = isSelected(item)
                    Button {
                        onTap(item)
                    } label: {
                        HStack(spacing: 3) {
                            if selected {
                                Image(systemName: "checkmark")
                                    .font(.system(size: 9, weight: .bold))
                                    .accessibilityHidden(true)
                            }
                            // "Downtown / Court Ave" does not fit on one line.
                            Text(item)
                                .font(.caption.weight(.medium))
                                .lineLimit(2)
                                .multilineTextAlignment(.leading)
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(selected ? Color.accentColor : Color(.systemGray6), in: RoundedRectangle(cornerRadius: 14))
                        .foregroundStyle(selected ? .white : .primary)
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(selected ? .isSelected : [])
                }
            }
        }
        // SearchableChipGrid puts a TextField above this grid, and a popover
        // has no Done button - so without this there is no gesture to put the
        // keyboard away (IOS-AUDIT-UX-056, closing a gap the search field
        // introduced in IOS-AUDIT-UX-055).
        .scrollDismissesKeyboard(.interactively)
    }
}

#Preview {
    RestaurantInlineFilters(viewModel: RestaurantsViewModel())
        .padding()
}

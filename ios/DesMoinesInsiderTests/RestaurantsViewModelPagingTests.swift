import XCTest
@testable import DesMoinesInsider

/// IOS-DD-RESTAURANTS-02 / 04 / 13 / 14: the Dining list under overlapping
/// requests, Open Now's auto-fill, the fuzzy fallback and the cache key.
///
/// Requests are held open with FakeRestaurantFeed and completed out of order,
/// the only way to show the generation token works.
@MainActor
final class RestaurantsViewModelPagingTests: XCTestCase {

    typealias Feed = FakeRestaurantFeed

    private func loadedViewModel(_ fake: Feed, total: Int = 90) async -> RestaurantsViewModel {
        let vm = RestaurantsViewModel(service: fake)
        let first = Task { await vm.fetchRestaurants(reset: true) }
        _ = await waitUntil { fake.queries.count == 1 }
        fake.resume(0, with: .success(Feed.page(0..<30, total: total)))
        await first.value
        return vm
    }

    // MARK: - 1: a stale load-more never lands after a refresh

    func testAStaleLoadMoreIsDroppedAfterARefresh() async {
        let fake = Feed()
        let vm = await loadedViewModel(fake)
        XCTAssertEqual(vm.restaurants.count, 30)

        vm.loadMoreIfNeeded(currentItem: vm.arrangedRestaurants.last)
        let started = await waitUntil { fake.queries.count == 2 }
        XCTAssertTrue(started)
        XCTAssertEqual(fake.queries[1].offset, 30)

        let refresh = Task { await vm.refresh() }
        let refreshing = await waitUntil { fake.queries.count == 3 }
        XCTAssertTrue(refreshing)
        XCTAssertEqual(fake.queries[2].offset, 0)

        // The refresh answers first, then the stale load-more.
        fake.resume(2, with: .success(Feed.page(100..<130, total: 90)))
        _ = await refresh.value
        fake.resume(1, with: .success(Feed.page(200..<230, total: 90)))
        await settle()

        XCTAssertEqual(vm.restaurants.count, 30)
        XCTAssertEqual(vm.restaurants.first?.id, "r100")
        XCTAssertFalse(vm.restaurants.contains { $0.id == "r200" })
        XCTAssertFalse(vm.isLoadingMore)
    }

    // MARK: - 2: a failed refilter keeps the rows and says so

    func testAFailedRefilterKeepsRowsAndReportsTheError() async {
        let fake = Feed()
        let vm = await loadedViewModel(fake)

        let refresh = Task { await vm.refresh() }
        let started = await waitUntil { fake.queries.count == 2 }
        XCTAssertTrue(started)
        fake.resume(1, with: .failure(URLError(.timedOut)))
        let succeeded = await refresh.value

        XCTAssertFalse(succeeded, "the pull-to-refresh haptic must not report success")
        XCTAssertNotNil(vm.errorMessage)
        XCTAssertTrue(vm.lastFetchFailed)
        XCTAssertEqual(vm.restaurants.count, 30)
    }

    // MARK: - 3: cancellation is not an error

    func testCancellationLeavesNoErrorAndClearsLoading() async {
        let fake = Feed()
        let vm = RestaurantsViewModel(service: fake)
        let fetch = Task { await vm.fetchRestaurants(reset: true) }
        let started = await waitUntil { fake.queries.count == 1 }
        XCTAssertTrue(started)
        XCTAssertTrue(vm.isLoading)

        fake.resume(0, with: .failure(CancellationError()))
        await fetch.value

        XCTAssertNil(vm.errorMessage)
        XCTAssertFalse(vm.isLoading)
    }

    // MARK: - 4: only the first page is sponsor-arranged

    func testASponsoredRowOnPageTwoDoesNotJumpToTheTop() async {
        let fake = Feed()
        let vm = await loadedViewModel(fake, total: 60)

        vm.loadMoreIfNeeded(currentItem: vm.arrangedRestaurants.last)
        let started = await waitUntil { fake.queries.count == 2 }
        XCTAssertTrue(started)
        var page2 = (30..<60).map { Feed.restaurant("r\($0)") }
        page2[10] = Feed.restaurant("r40", sponsored: true)
        fake.resume(1, with: .success(Feed.page(page2, total: 60, hasMore: false)))
        let appended = await waitUntil { vm.restaurants.count == 60 }
        XCTAssertTrue(appended)

        let index = vm.arrangedRestaurants.firstIndex { $0.id == "r40" }
        XCTAssertNotNil(index)
        XCTAssertGreaterThan(index ?? 0, 29)
    }

    // MARK: - 5: a row that shifts pages is shown once

    func testADuplicateIdAcrossPagesIsAppendedOnce() async {
        let fake = Feed()
        let vm = await loadedViewModel(fake, total: 60)

        vm.loadMoreIfNeeded(currentItem: vm.arrangedRestaurants.last)
        let started = await waitUntil { fake.queries.count == 2 }
        XCTAssertTrue(started)
        // r29 ended page one and comes back first on page two.
        fake.resume(1, with: .success(Feed.page(29..<59, total: 60)))
        let done = await waitUntil { !vm.isLoadingMore && vm.restaurants.count > 30 }
        XCTAssertTrue(done)

        XCTAssertEqual(vm.restaurants.count, 59)
        XCTAssertEqual(Set(vm.restaurants.map(\.id)).count, 59)
    }

    // MARK: - 6: one rotation seed per list

    func testEveryPageOfAListCarriesTheSameRotationSeed() async {
        let fake = Feed()
        let vm = await loadedViewModel(fake)

        vm.loadMoreIfNeeded(currentItem: vm.arrangedRestaurants.last)
        let started = await waitUntil { fake.queries.count == 2 }
        XCTAssertTrue(started)

        XCTAssertNotNil(fake.queries[0].rotationSeed)
        XCTAssertEqual(fake.queries[0].rotationSeed, fake.queries[1].rotationSeed)
        fake.resume(1, with: .success(Feed.page(30..<60, total: 90)))
    }

    // MARK: - Open Now auto-fill (IOS-DD-RESTAURANTS-04)

    func testOpenNowLoadsFurtherPagesItselfThenStops() async {
        // Rows with no hours are never "open", so every page adds nothing.
        let fake = Feed { query in
            .success(Feed.page(query.offset..<(query.offset + 30), total: 1000))
        }
        let vm = RestaurantsViewModel(service: fake)
        vm.showOpenNowOnly = true
        await vm.fetchRestaurants(reset: true)

        let filled = await waitUntil { fake.queries.count == 1 + RestaurantsViewModel.maxAutoFillPages }
        XCTAssertTrue(filled)
        await settle()
        await settle()
        XCTAssertEqual(fake.queries.count, 1 + RestaurantsViewModel.maxAutoFillPages, "stops after the cap")
        XCTAssertTrue(vm.restaurants.isEmpty)
        XCTAssertFalse(vm.isAutoFilling)
        XCTAssertEqual(fake.queries.last?.offset, 30 * RestaurantsViewModel.maxAutoFillPages)
    }

    func testOpenNowStopsWhenThereAreNoMorePages() async {
        let fake = Feed { query in
            .success(Feed.page(query.offset..<(query.offset + 30), total: 60, hasMore: query.offset == 0))
        }
        let vm = RestaurantsViewModel(service: fake)
        vm.showOpenNowOnly = true
        await vm.fetchRestaurants(reset: true)

        let filled = await waitUntil { fake.queries.count == 2 }
        XCTAssertTrue(filled)
        await settle()
        XCTAssertEqual(fake.queries.count, 2)
    }

    // MARK: - Dietary is server-side (IOS-DD-RESTAURANTS-04)

    func testDietaryIsSentAndNotFilteredLocally() async {
        let fake = Feed { _ in .success(Feed.page(0..<5, total: 5, hasMore: false)) }
        let vm = RestaurantsViewModel(service: fake)
        vm.selectedDietary = ["vegan"]
        let fetched = await waitUntil { vm.restaurants.count == 5 }

        XCTAssertTrue(fetched, "no row mentions vegan, and none is dropped on the device")
        XCTAssertEqual(fake.queries.last?.dietary, ["vegan"])
    }

    // MARK: - Fuzzy fallback (IOS-DD-RESTAURANTS-13)

    func testAnEmptySearchFallsBackToFuzzyMatches() async {
        let fake = Feed { _ in .success(Feed.page([Restaurant](), total: 0, hasMore: false)) }
        fake.fuzzyResult = [Feed.restaurant("r1")]
        let vm = RestaurantsViewModel(service: fake)
        vm.searchText = "harbingr"
        let shown = await waitUntil { vm.isFuzzyFallback }

        XCTAssertTrue(shown)
        XCTAssertEqual(vm.restaurants.map(\.id), ["r1"])
        XCTAssertEqual(fake.fuzzyQueries, ["harbingr"])
        XCTAssertFalse(vm.hasMore)
    }

    func testNoFuzzyFallbackWhenAnotherFilterIsSet() async {
        let fake = Feed { _ in .success(Feed.page([Restaurant](), total: 0, hasMore: false)) }
        fake.fuzzyResult = [Feed.restaurant("r1")]
        let vm = RestaurantsViewModel(service: fake)
        vm.selectedCuisines = ["Italian"]
        vm.searchText = "harbingr"
        let fetched = await waitUntil { fake.queries.contains { $0.searchText == "harbingr" } }
        XCTAssertTrue(fetched)
        await settle()

        XCTAssertTrue(fake.fuzzyQueries.isEmpty)
        XCTAssertFalse(vm.isFuzzyFallback)
    }

    // MARK: - Cache key (IOS-DD-RESTAURANTS-14)

    private func key(search: String = "", dietary: Set<String> = []) -> String? {
        RestaurantsViewModel.cacheKey(
            searchText: search, cuisines: [], priceRanges: [], locations: [], dietary: dietary,
            minRating: 0, featuredOnly: false, newOpeningsOnly: false, sortBy: .popularity
        )
    }

    func testASearchIsNeverCached() {
        XCTAssertNil(key(search: "zombie burger"))
    }

    func testDietaryIsInTheKey() {
        let k = key(dietary: ["vegan"])
        XCTAssertNotNil(k)
        XCTAssertTrue(k?.contains("d-vegan") ?? false)
        XCTAssertFalse(k?.contains("zombie") ?? true)
    }

    func testNearestIsNeverCached() {
        XCTAssertNil(RestaurantsViewModel.cacheKey(
            searchText: "", cuisines: [], priceRanges: [], locations: [], dietary: [],
            minRating: 0, featuredOnly: false, newOpeningsOnly: false, sortBy: .nearest
        ))
    }

    // MARK: - Offline start and recovery

    /// The phone's connection, as the view model sees it.
    @MainActor private final class Phone { var isOnline = false }

    func testAnOfflineStartShowsTheSavedCopyAndAReconnectFetches() async {
        await QueryCache.shared.clearAll()
        let rows = [Feed.restaurant("saved")]
        let key = RestaurantsViewModel.cacheKey(
            searchText: "", cuisines: [], priceRanges: [], locations: [], dietary: [],
            minRating: 0, featuredOnly: false, newOpeningsOnly: false, sortBy: .popularity
        )
        await QueryCache.shared.set(key ?? "", value: rows)

        let fake = Feed { _ in .success(Feed.page(0..<3, total: 3, hasMore: false)) }
        fake.respondCuisines = { $0 == 0 ? .failure(URLError(.notConnectedToInternet)) : .success(["Thai"]) }
        let phone = Phone()
        let vm = RestaurantsViewModel(service: fake, isOnline: { phone.isOnline })

        await vm.loadInitialData()
        XCTAssertEqual(vm.restaurants.map(\.id), ["saved"])
        XCTAssertTrue(vm.servedFromStaleCache)
        XCTAssertNotNil(vm.savedCopyDate)
        XCTAssertTrue(fake.queries.isEmpty)
        XCTAssertEqual(vm.cuisineState, .failed)
        XCTAssertTrue(vm.needsReloadOnReconnect)

        phone.isOnline = true
        await vm.reloadAfterReconnect()
        XCTAssertEqual(vm.restaurants.count, 3)
        XCTAssertFalse(vm.servedFromStaleCache)
        XCTAssertNil(vm.savedCopyDate)
        XCTAssertEqual(vm.availableCuisines, ["Thai"])
        XCTAssertFalse(vm.needsReloadOnReconnect)
        await QueryCache.shared.clearAll()
    }

    func testReturningToDiningOnlineReplacesASavedCopy() async {
        await QueryCache.shared.clearAll()
        let key = RestaurantsViewModel.cacheKey(
            searchText: "", cuisines: [], priceRanges: [], locations: [], dietary: [],
            minRating: 0, featuredOnly: false, newOpeningsOnly: false, sortBy: .popularity
        )
        await QueryCache.shared.set(key ?? "", value: [Feed.restaurant("saved")])
        let fake = Feed { _ in .success(Feed.page(0..<3, total: 3, hasMore: false)) }
        let phone = Phone()
        let vm = RestaurantsViewModel(service: fake, isOnline: { phone.isOnline })
        await vm.loadInitialData()
        XCTAssertTrue(vm.servedFromStaleCache)

        phone.isOnline = true
        await vm.loadInitialData()
        XCTAssertEqual(vm.restaurants.count, 3)
        await QueryCache.shared.clearAll()
    }

    func testSavedCopyText() {
        func central(_ day: Int, _ hour: Int, _ minute: Int) -> Date {
            DesMoinesTime.calendar.date(from: DateComponents(year: 2026, month: 12, day: day, hour: hour, minute: minute))!
        }
        let saved = central(20, 18, 40)
        XCTAssertTrue(RestaurantsViewModel.savedCopyText(savedAt: saved, now: central(20, 21, 0))
            .hasPrefix("Saved copy from 6:40 PM"))
        XCTAssertTrue(RestaurantsViewModel.savedCopyText(savedAt: saved, now: central(21, 8, 0))
            .hasPrefix("Saved copy from Dec 20, 6:40 PM"))
    }

    // MARK: - Cuisines

    func testCuisinesRecoverAfterOneFailure() async {
        await QueryCache.shared.clearAll()
        let fake = Feed { _ in .success(Feed.page(0..<3, total: 3, hasMore: false)) }
        fake.respondCuisines = { $0 == 0 ? .failure(URLError(.timedOut)) : .success(["Thai", "Italian"]) }
        let vm = RestaurantsViewModel(service: fake, isOnline: { true })
        await vm.loadInitialData()
        XCTAssertEqual(vm.cuisineState, .failed)
        XCTAssertTrue(vm.availableCuisines.isEmpty)

        await vm.refresh()
        XCTAssertEqual(vm.cuisineState, .loaded)
        XCTAssertEqual(vm.availableCuisines, ["Thai", "Italian"])
        await QueryCache.shared.clearAll()
    }

    // MARK: - Refiltering

    func testRefilteringIsTrueFromTheTapUntilTheRowsLand() async {
        let fake = Feed()
        let vm = await loadedViewModel(fake)
        XCTAssertFalse(vm.isRefiltering)

        vm.selectedDietary = ["vegan"]
        XCTAssertTrue(vm.isRefiltering, "during the debounce, before any request")
        XCTAssertEqual(fake.queries.count, 1)

        let sent = await waitUntil { fake.queries.count == 2 }
        XCTAssertTrue(sent)
        XCTAssertTrue(vm.isRefiltering)
        fake.resume(1, with: .success(Feed.page(0..<2, total: 2, hasMore: false)))
        let landed = await waitUntil { !vm.isRefiltering }
        XCTAssertTrue(landed)
        XCTAssertEqual(vm.restaurants.count, 2)
    }

    func testRefilteringEndsAfterAnErrorAndKeepsTheRows() async {
        let fake = Feed()
        let vm = await loadedViewModel(fake)
        vm.selectedDietary = ["vegan"]
        let sent = await waitUntil { fake.queries.count == 2 }
        XCTAssertTrue(sent)
        fake.resume(1, with: .failure(URLError(.timedOut)))
        let ended = await waitUntil { !vm.isRefiltering }
        XCTAssertTrue(ended)
        XCTAssertTrue(vm.lastFetchFailed)
        XCTAssertEqual(vm.restaurants.count, 30)
    }

    // MARK: - Nearest

    private let downtown = RestaurantsService.Origin(latitude: 41.5868, longitude: -93.625)

    func testDeniedLocationRestoresTheSortWithoutFetching() async {
        let fake = Feed { _ in .success(Feed.page(0..<30, total: 90)) }
        let vm = RestaurantsViewModel(service: fake, isOnline: { true }, locate: { throw URLError(.cancelled) })
        vm.sortBy = .rating
        _ = await waitUntil { vm.restaurants.count == 30 }
        let before = fake.queries.count

        vm.sortBy = .nearest
        XCTAssertTrue(vm.isFindingLocation)
        let restored = await waitUntil { vm.sortBy == .rating }
        XCTAssertTrue(restored)
        XCTAssertFalse(vm.isFindingLocation)
        XCTAssertEqual(vm.locationNotice, RestaurantsViewModel.locationFailedText)
        await settle()
        XCTAssertEqual(fake.queries.count, before, "the rows never left the old sort")
        XCTAssertFalse(vm.isRefiltering)
    }

    func testEveryPageIsMeasuredFromTheSamePointAndNothingIsCached() async {
        await QueryCache.shared.clearAll()
        var fixes = 0
        let origin = downtown
        let fake = Feed { query in .success(Feed.page(query.offset..<(query.offset + 30), total: 200)) }
        let vm = RestaurantsViewModel(service: fake, isOnline: { true }, locate: {
            fixes += 1
            return .init(latitude: origin.latitude + Double(fixes - 1), longitude: origin.longitude)
        })
        vm.sortBy = .nearest
        let loaded = await waitUntil { vm.restaurants.count == 30 }
        XCTAssertTrue(loaded)
        XCTAssertEqual(vm.resultCountText, "The 200 nearest")

        vm.loadMoreIfNeeded(currentItem: vm.arrangedRestaurants.last)
        let more = await waitUntil { vm.restaurants.count == 60 }
        XCTAssertTrue(more)
        XCTAssertEqual(fake.queries.map(\.origin), [downtown, downtown])
        XCTAssertEqual(fake.queries.map(\.sortBy), [.nearest, .nearest])
        XCTAssertEqual(fixes, 1)

        await settle()
        let files = await QueryCache.shared.diskFilenamesForTesting()
        XCTAssertTrue(files.isEmpty, "\(files)")
    }

    func testAMissingDistanceFunctionRestoresTheSort() async {
        let origin = downtown
        let fake = Feed { query in
            query.sortBy == .nearest
                ? .failure(MissingFunction())
                : .success(Feed.page(0..<30, total: 90))
        }
        let vm = RestaurantsViewModel(service: fake, isOnline: { true }, locate: { origin })
        vm.sortBy = .nearest
        let restored = await waitUntil { vm.sortBy == .popularity && vm.restaurants.count == 30 }
        XCTAssertTrue(restored)
        XCTAssertEqual(vm.locationNotice, RestaurantsViewModel.locationFailedText)
        XCTAssertNil(vm.errorMessage)
    }

    private struct MissingFunction: Error { let code = "PGRST202" }

    // MARK: - Dishes

    private func dish(_ id: String, _ name: String = "Pho") -> DishMatch {
        DishMatch(restaurant: Feed.restaurant(id), dish: name)
    }

    func testAStaleDishAnswerIsDropped() async {
        let fake = Feed { _ in .success(Feed.page([Restaurant](), total: 0, hasMore: false)) }
        let vm = RestaurantsViewModel(service: fake, isOnline: { true })
        vm.searchText = "pho"
        let first = await waitUntil { fake.dishQueries == ["pho"] }
        XCTAssertTrue(first)
        vm.searchText = "ramen"
        let second = await waitUntil { fake.dishQueries == ["pho", "ramen"] }
        XCTAssertTrue(second)

        fake.resumeDishes(1, with: .success([dish("r2", "Ramen")]))
        let landed = await waitUntil { !vm.dishes(at: Date(timeIntervalSince1970: 0)).isEmpty }
        XCTAssertTrue(landed, "shown even though the restaurant list is empty")
        fake.resumeDishes(0, with: .success([dish("r1")]))
        await settle()
        XCTAssertEqual(vm.dishes(at: Date(timeIntervalSince1970: 0)).map(\.dish), ["Ramen"])
    }

    func testAMissingDishFunctionHidesTheSectionAndAFailureOffersRetry() async {
        let fake = Feed { _ in .success(Feed.page(0..<3, total: 3, hasMore: false)) }
        fake.respondDishes = { $0 == "pho" ? .failure(MissingFunction()) : .failure(URLError(.timedOut)) }
        let vm = RestaurantsViewModel(service: fake, isOnline: { true })
        vm.searchText = "pho"
        _ = await waitUntil { fake.dishQueries.count == 1 }
        await settle()
        XCTAssertFalse(vm.dishSearchFailed)

        vm.searchText = "ramen"
        let failed = await waitUntil { vm.dishSearchFailed }
        XCTAssertTrue(failed)

        fake.respondDishes = { _ in .success([DishMatch(restaurant: Feed.restaurant("r9"), dish: "Ramen")]) }
        vm.retryDishSearch()
        let recovered = await waitUntil { !vm.dishes(at: Date(timeIntervalSince1970: 0)).isEmpty }
        XCTAssertTrue(recovered)
        XCTAssertFalse(vm.dishSearchFailed)
    }

    func testAShortSearchDoesNotAskTheMenus() async {
        let fake = Feed { _ in .success(Feed.page(0..<3, total: 3, hasMore: false)) }
        let vm = RestaurantsViewModel(service: fake, isOnline: { true })
        vm.searchText = "ph"
        _ = await waitUntil { fake.queries.count == 1 }
        try? await Task.sleep(for: .milliseconds(250))
        XCTAssertTrue(fake.dishQueries.isEmpty)
    }
}

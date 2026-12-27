import XCTest
@testable import DesMoinesInsider

/// IOS-DD-RESTAURANTS-03 / 04 / 05 / 07: how a Dining query becomes a
/// PostgREST request, checked on the pure helpers the service uses.
final class RestaurantsQueryBuilderTests: XCTestCase {

    typealias Service = RestaurantsService
    typealias Query = RestaurantsService.RestaurantsQuery

    // MARK: - Prefix search (hubSearchQuery)

    func testPrefixSearch() {
        XCTAssertEqual(Service.prefixTsQuery("harb")?.query, "harb:*")
        XCTAssertEqual(Service.prefixTsQuery("harb")?.websearch, false)
        XCTAssertEqual(Service.prefixTsQuery("zombie burger")?.query, "zombie & burger:*")
        XCTAssertEqual(Service.prefixTsQuery("joe's (tacos)")?.query, "joe & s & tacos:*")
    }

    func testQuotesGoToWebsearch() {
        let q = Service.prefixTsQuery("\"exact phrase\"")
        XCTAssertEqual(q?.websearch, true)
        XCTAssertEqual(q?.query, "\"exact phrase\"")
        XCTAssertEqual(Service.prefixTsQuery("tacos OR burgers")?.websearch, true)
    }

    func testBlankSearchIsNil() {
        XCTAssertNil(Service.prefixTsQuery("   "))
    }

    // MARK: - Rotation seed

    private func utc(_ iso: String) -> Date {
        ISO8601DateFormatter().date(from: iso)!
    }

    func testRotationSeedFollowsTheCentralDay() {
        let evening = Service.rotationSeed(now: utc("2026-09-27T23:30:00Z"))   // 18:30 CDT on the 27th
        let lateNight = Service.rotationSeed(now: utc("2026-09-28T04:30:00Z")) // 23:30 CDT on the 27th
        let afterMidnight = Service.rotationSeed(now: utc("2026-09-28T05:30:00Z")) // 00:30 CDT on the 28th
        XCTAssertEqual(evening, lateNight)
        XCTAssertEqual(afterMidnight, evening + 1)
    }

    // MARK: - Missing-function fallback

    /// Shaped like PostgrestError: a `code` field.
    private struct CodedError: Error {
        let code: String?
        let message = ""
    }

    func testOnlyAMissingFunctionFallsBack() {
        XCTAssertTrue(Service.isMissingFunctionError(CodedError(code: "PGRST202")))
        XCTAssertTrue(Service.isMissingFunctionError(CodedError(code: "42883")))
        XCTAssertFalse(Service.isMissingFunctionError(CodedError(code: "57014")))
        XCTAssertFalse(Service.isMissingFunctionError(URLError(.timedOut)))
    }

    // MARK: - Unvisitable rows last

    func testDeprioritizeKeepsOrderWithinEachBand() {
        func row(_ id: String, _ status: String?, business: String? = nil) -> Restaurant {
            var r = Restaurant(id: id, name: id)
            r.status = status
            r.businessStatus = business
            return r
        }
        let rows = [
            row("closed1", "closed"),
            row("open1", "open"),
            row("soon1", "opening_soon"),
            row("open2", nil),
            row("gone", "open", business: "CLOSED_PERMANENTLY"),
            row("new1", "newly_opened"),
            row("soon2", "announced"),
        ]
        XCTAssertEqual(
            Service.deprioritizeUnvisitable(rows).map(\.id),
            ["open1", "open2", "new1", "soon1", "soon2", "closed1", "gone"]
        )
    }

    // MARK: - Which path

    func testRotationRPCOnlyForAPlainPopularityList() {
        var q = Query()
        XCTAssertTrue(Service.usesRotationRPC(q))
        q.searchText = "harb"
        XCTAssertFalse(Service.usesRotationRPC(q), "a search takes the prefix-search table path")

        q = Query()
        q.dietary = ["vegan"]
        XCTAssertFalse(Service.usesRotationRPC(q))

        q = Query()
        q.statuses = ["opening_soon"]
        XCTAssertFalse(Service.usesRotationRPC(q))

        q = Query()
        q.sortBy = .rating
        XCTAssertFalse(Service.usesRotationRPC(q))
    }

    // MARK: - Dietary (DIETARY_KEYWORDS)

    func testVeganOrGroup() {
        XCTAssertEqual(
            Service.dietaryOrGroup(["vegan"]),
            #"description.ilike."%vegan%",cuisine.ilike."%vegan%",name.ilike."%vegan%""#
        )
    }

    func testGlutenFreeKeepsItsHyphenAndAddsNoStrayWildcard() {
        let group = Service.dietaryOrGroup(["gluten-free"]) ?? ""
        XCTAssertTrue(group.contains(#"name.ilike."%gluten-free%""#))
        XCTAssertTrue(group.contains(#"name.ilike."%gluten free%""#))
        XCTAssertTrue(group.contains(#"name.ilike."%celiac%""#))
        XCTAssertFalse(group.contains("%%"))
    }

    // IOS-AUDIT-FEAT-044: the keto and kosher keywords the web's DIETS uses.
    func testKetoMatchesKetogenic() {
        let group = Service.dietaryOrGroup(["keto"]) ?? ""
        XCTAssertTrue(group.contains(#"description.ilike."%ketogenic%""#))
        XCTAssertTrue(group.contains(#"name.ilike."%low carb%""#))
    }

    func testKosherOrGroup() {
        XCTAssertEqual(
            Service.dietaryOrGroup(["kosher"]),
            #"description.ilike."%kosher%",cuisine.ilike."%kosher%",name.ilike."%kosher%""#
        )
    }

    func testUnknownDietIsDropped() {
        XCTAssertNil(Service.dietaryOrGroup(["paleo"]))
    }

    // MARK: - Areas (LocationArea)

    func testAreasBecomeOneOrGroupAndForceTheTablePath() {
        var q = Query()
        q.locations = ["East Village", "Ankeny"]
        XCTAssertEqual(
            Service.orGroups(for: q),
            [LocationArea.eastVillage.filterClause + "," + LocationArea.ankeny.filterClause] + Service.notClosedGroups
        )
        XCTAssertFalse(Service.usesRotationRPC(q))
    }

    func testALegacyAddressIsNotAnArea() {
        var q = Query()
        q.locations = ["100 Main St"]
        XCTAssertEqual(Service.orGroups(for: q), Service.notClosedGroups)
        XCTAssertTrue(Service.usesRotationRPC(q))
        XCTAssertEqual(Service.splitLocations(q.locations).legacy, ["100 Main St"])
    }

    func testDietaryAndAreaNestIntoOneOrParam() {
        var q = Query()
        q.locations = ["Ankeny"]
        q.dietary = ["vegan"]
        let groups = Service.orGroups(for: q)
        XCTAssertEqual(groups.count, 4)
        XCTAssertEqual(
            EventsService.combineOrGroups(groups),
            "and(or(\(groups[0])),or(\(groups[1])),or(\(groups[2])),or(\(groups[3])))"
        )
    }

    // MARK: - Closed places

    func testBrowsingLeavesOutBothKindsOfClosed() {
        var q = Query()
        q.sortBy = .rating
        XCTAssertEqual(Service.orGroups(for: q), [
            "status.is.null,status.not.in.(closed,permanently_closed,closed_permanently)",
            "business_status.is.null,business_status.neq.CLOSED_PERMANENTLY",
        ])
        q.searchText = "   "
        XCTAssertEqual(Service.orGroups(for: q), Service.notClosedGroups, "spaces are not a search")
    }

    func testASearchByNameStillFindsAClosedPlace() {
        var q = Query()
        q.searchText = "zombie"
        XCTAssertEqual(Service.orGroups(for: q), [])
    }

    private func row(_ id: String, _ status: String?) -> Restaurant {
        var r = Restaurant(id: id, name: id)
        r.status = status
        return r
    }

    func testAnUpcomingPlaceKeepsItsPlaceInAnAlphabeticalList() {
        let rows = [row("a", "closed"), row("b", "opening_soon"), row("c", "open")]
        var q = Query()
        q.sortBy = .alphabetical
        XCTAssertEqual(Service.arrangeForVisiting(rows, query: q).map(\.id), ["b", "c", "a"])
        q.sortBy = .popularity
        XCTAssertEqual(Service.arrangeForVisiting(rows, query: q).map(\.id), ["c", "b", "a"])
        q.statuses = ["opening_soon"]
        XCTAssertEqual(Service.arrangeForVisiting(rows, query: q).map(\.id), ["a", "b", "c"])
    }

    func testARelevanceSearchKeepsTheBestMatchFirstEvenWhenClosed() {
        var q = Query()
        q.searchText = "zombie"
        let rows = [row("best", "closed"), row("other", "open")]
        XCTAssertEqual(Service.arrangeForVisiting(rows, query: q).map(\.id), ["best", "other"])
    }

    // MARK: - Order

    func testEverySortEndsOnAUniqueKey() {
        for sort in RestaurantSortOption.allCases {
            for (search, statuses) in [(nil, nil), ("pho", nil), (nil, ["opening_soon"])] as [(String?, [String]?)] {
                var q = Query()
                q.sortBy = sort
                q.searchText = search
                q.statuses = statuses
                XCTAssertEqual(Service.sortKeys(for: q).last, .init(column: "id", ascending: true), "\(sort)")
            }
        }
    }

    func testTheSearchFallbackIsOrderedByName() {
        var q = Query()
        q.searchText = "pho"
        XCTAssertEqual(Service.sortKeys(for: q).map(\.column), ["name", "id"])
        q.sortBy = .rating
        XCTAssertEqual(Service.sortKeys(for: q).first?.column, "rating")
    }

    // MARK: - Relevance

    func testRelevanceOnlyForASearchOnTheDefaultSort() {
        var q = Query()
        XCTAssertNil(Service.relevanceSearch(for: q))
        q.searchText = "zombie burger"
        XCTAssertEqual(Service.relevanceSearch(for: q)?.query, "zombie & burger:*")
        XCTAssertEqual(Service.relevanceSearch(for: q)?.websearch, false)
        q.sortBy = .rating
        XCTAssertNil(Service.relevanceSearch(for: q), "a sort the user picked wins")
        q.sortBy = .popularity
        q.statuses = ["opening_soon"]
        XCTAssertNil(Service.relevanceSearch(for: q))
    }

    func testAMissingRPCFallsBackAndOtherErrorsAreThrown() async throws {
        let value = try await Service.orWhenFunctionIsMissing {
            throw CodedError(code: "PGRST202")
        } fallback: { "table" }
        XCTAssertEqual(value, "table")

        do {
            _ = try await Service.orWhenFunctionIsMissing {
                throw CodedError(code: "57014")
            } fallback: { "table" }
            XCTFail("a timeout must not be answered by a second query")
        } catch {
            XCTAssertEqual((error as? CodedError)?.code, "57014")
        }
    }

    // MARK: - Des Moines

    func testDesMoinesRestaurantsAlsoMatchByAddress() {
        XCTAssertEqual(
            LocationArea.desMoines.restaurantFilterClause,
            #"city.ilike.Des Moines,and(city.is.null,or(location.ilike."%, Des Moines",location.ilike."%, Des Moines, IA%",location.ilike."%, Des Moines, Iowa%"))"#
        )
        var q = Query()
        q.locations = ["Des Moines"]
        XCTAssertEqual(Service.orGroups(for: q).first, LocationArea.desMoines.restaurantFilterClause)
    }

    func testTheEventsClauseIsUnchanged() {
        XCTAssertEqual(LocationArea.desMoines.filterClause, "city.ilike.Des Moines")
        for area in LocationArea.allCases where area != .desMoines {
            XCTAssertEqual(area.restaurantFilterClause, area.filterClause)
        }
    }

    func testTheTownRuleOnTheDevice() {
        func matches(_ area: LocationArea, city: String?, _ location: String?) -> Bool {
            area.containsRestaurant(city: city, location: location, latitude: nil, longitude: nil)
        }
        XCTAssertTrue(matches(.desMoines, city: "des moines", nil))
        XCTAssertTrue(matches(.desMoines, city: nil, "300 E Grand Ave, Des Moines, IA 50309"))
        XCTAssertFalse(matches(.desMoines, city: nil, "1 Main St, West Des Moines, IA 50265"))
        XCTAssertFalse(matches(.desMoines, city: "Ankeny", "1 Main St, Des Moines, IA"))
        XCTAssertFalse(matches(.eastVillage, city: "Des Moines", nil), "no coordinates")
    }
}

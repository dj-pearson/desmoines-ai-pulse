package com.desmoines.aipulse.data.remote

import com.desmoines.aipulse.data.model.LatLng
import com.desmoines.aipulse.data.model.RestaurantArea
import com.desmoines.aipulse.data.model.RestaurantDiet
import com.desmoines.aipulse.data.model.RestaurantSortOption
import io.github.jan.supabase.createSupabaseClient
import io.github.jan.supabase.postgrest.Postgrest
import io.ktor.client.engine.okhttp.OkHttp
import kotlinx.coroutines.runBlocking
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.IOException
import java.time.Instant
import java.time.LocalDate

/** The requests the Dining list and detail really send, through supabase-kt, with the socket faked. */
class RestaurantsRemoteDataSourceTest {

    private class Sent(val path: String, val query: Map<String, List<String>>, val body: String)
    private class Reply(val code: Int = 200, val body: String = "[]", val range: String? = null)

    private val sent = mutableListOf<Sent>()
    private var reply: (Sent) -> Reply = { Reply() }

    private val fakeSocket = Interceptor { chain ->
        val request = chain.request()
        val call = Sent(
            path = request.url.encodedPath.substringAfter("/rest/v1/"),
            query = request.url.queryParameterNames.associateWith { request.url.queryParameterValues(it).map(String?::orEmpty) },
            body = request.bodyText(),
        )
        sent += call
        val answer = reply(call)
        Response.Builder()
            .request(request)
            .protocol(Protocol.HTTP_1_1)
            .code(answer.code)
            .message("reply")
            .apply { answer.range?.let { header("Content-Range", it) } }
            .body(answer.body.toResponseBody("application/json".toMediaType()))
            .build()
    }

    private fun Request.bodyText(): String = Buffer().also { body?.writeTo(it) }.readUtf8()

    private val source = RestaurantsRemoteDataSource(
        createSupabaseClient("https://example.supabase.co", "anon") {
            httpEngine = OkHttp.create { addInterceptor(fakeSocket) }
            install(Postgrest)
        },
    )

    private val missing = Reply(404, """{"code":"PGRST202","message":"Could not find the function"}""")

    private fun row(id: String, extra: String = "") = """{"id":"$id","name":"Place $id"$extra}"""

    private fun Sent.one(name: String): String? = query[name]?.single()

    // region Which path answers

    @Test
    fun `the default browse asks the rotation RPC with the seed it was given`() = runBlocking {
        reply = { Reply(body = """[{"restaurant_data":${row("a")},"total_count":45}]""") }

        val page = source.fetchRestaurants(RestaurantsQuery(rotationSeed = 20_800))

        assertEquals("rpc/get_rotated_restaurants", sent.single().path)
        assertTrue("\"rotation_seed\":20800" in sent.single().body, sent.single().body)
        assertEquals(45, page.totalCount)
        assertTrue(page.hasMore)
    }

    @Test
    fun `a timeout is an error and does not run the table query`() {
        reply = { throw IOException("timeout") }
        assertThrows(Exception::class.java) { runBlocking { source.fetchRestaurants() } }
        assertEquals(listOf("rpc/get_rotated_restaurants"), sent.map { it.path }.distinct())
    }

    @Test
    fun `a statement timeout from Postgres does not run the table query either`() {
        reply = { Reply(500, """{"code":"57014","message":"canceling statement due to statement timeout"}""") }
        assertThrows(Exception::class.java) { runBlocking { source.fetchRestaurants() } }
        assertEquals(listOf("rpc/get_rotated_restaurants"), sent.map { it.path }.distinct())
    }

    @Test
    fun `a missing rotation RPC falls back to a table read without merged or closed places`() = runBlocking {
        reply = { if (it.path.startsWith("rpc/")) missing else Reply(body = "[${row("a")}]", range = "0-0/45") }

        val page = source.fetchRestaurants()

        val table = sent.last()
        assertEquals("restaurants", table.path)
        assertEquals("not.is.true", table.one("is_merged"))
        assertEquals(
            "(or(status.is.null,status.not.in.(closed,permanently_closed,closed_permanently))," +
                "or(business_status.is.null,business_status.neq.CLOSED_PERMANENTLY))",
            table.one("and"),
        )
        assertEquals(45, page.totalCount)
        assertTrue(page.hasMore)
    }

    // endregion

    // region Sorts

    @Test
    fun `every table sort ends on id and puts missing values last`() = runBlocking {
        val sorts = listOf(
            RestaurantSortOption.RATING to "rating.desc.nullslast",
            RestaurantSortOption.PRICE_LOW to "price_range.asc.nullslast",
            RestaurantSortOption.PRICE_HIGH to "price_range.desc.nullslast",
            RestaurantSortOption.ALPHABETICAL to "name.asc.nullslast",
            RestaurantSortOption.NEWEST to "created_at.desc.nullslast",
        )
        for ((sort, first) in sorts) {
            sent.clear()
            source.fetchRestaurants(RestaurantsQuery(sortBy = sort))
            val order = sent.single().query.getValue("order").joinToString(",")
            assertTrue(order.startsWith(first), "$sort sent $order")
            assertTrue(order.endsWith("id.asc.nullslast"), "$sort sent $order")
        }
    }

    @Test
    fun `new and coming soon lists the latest opening date first`() = runBlocking {
        source.fetchRestaurants(RestaurantsQuery(statuses = RestaurantQueryBuilder.OPENING_STATUSES))
        val table = sent.single()
        assertEquals("in.(\"newly_opened\",\"opening_soon\",\"announced\")", table.one("status"))
        assertTrue(table.query.getValue("order").joinToString(",").startsWith("opening_date.desc.nullslast"))
    }

    @Test
    fun `a page past the end is an empty last page, not a failure`() = runBlocking {
        reply = { Reply(416, """{"code":"PGRST103","message":"Requested range not satisfiable"}""") }
        val page = source.fetchRestaurants(RestaurantsQuery(sortBy = RestaurantSortOption.RATING, offset = 60))
        assertTrue(page.restaurants.isEmpty())
        assertFalse(page.hasMore)
    }

    // endregion

    // region Search and filters

    @Test
    fun `a search on the default sort is ranked by the relevance RPC and adds no order`() = runBlocking {
        source.fetchRestaurants(RestaurantsQuery(searchText = "zombie burger", minRating = 4.0))
        val call = sent.single()
        assertEquals("rpc/search_restaurants_by_relevance", call.path)
        assertTrue("\"search_query\":\"zombie & burger:*\"" in call.body, call.body)
        assertEquals("gte.4.0", call.one("rating"))
        assertNull(call.query["order"])
        // A search by name still finds a closed place.
        assertNull(call.query["and"])
        assertEquals("not.is.true", call.one("is_merged"))
    }

    @Test
    fun `without the relevance RPC a search reads the table by name then id`() = runBlocking {
        reply = { if (it.path.startsWith("rpc/")) missing else Reply() }
        source.fetchRestaurants(RestaurantsQuery(searchText = "harb"))
        val table = sent.last()
        assertEquals("fts(english).harb:*", table.one("search_vector"))
        assertEquals("name.asc.nullslast,id.asc.nullslast", table.query.getValue("order").joinToString(","))
    }

    @Test
    fun `area and diet are separate groups that must both hold`() = runBlocking {
        source.fetchRestaurants(
            RestaurantsQuery(areas = setOf(RestaurantArea.ANKENY), diets = setOf(RestaurantDiet.VEGAN)),
        )
        val call = sent.single()
        assertEquals("restaurants", call.path)
        val groups = call.one("and").orEmpty()
        assertTrue(groups.startsWith("(or(city.ilike.\"Ankeny\",and(city.is.null,"), groups)
        assertTrue("),or(name.ilike.\"%vegan%\",description.ilike.\"%vegan%\",cuisine.ilike.\"%vegan%\")," in groups, groups)
        assertNull(call.query["or"], "two or= parameters overwrite each other")
    }

    @Test
    fun `a cuisine with a comma stays one value`() = runBlocking {
        source.fetchRestaurants(
            RestaurantsQuery(cuisines = listOf("Bar, Grill"), sortBy = RestaurantSortOption.RATING),
        )
        assertEquals("in.(\"Bar, Grill\")", sent.single().one("cuisine"))
    }

    // endregion

    // region Nearby

    @Test
    fun `an empty nearby answer is an answer`() = runBlocking {
        assertTrue(source.fetchNearbyRestaurants(41.6, -93.6).isEmpty())
        assertEquals(listOf("rpc/restaurants_within_radius_v2"), sent.map { it.path })
    }

    @Test
    fun `nearby uses v1 only when v2 is missing`() = runBlocking {
        reply = { if (it.path.endsWith("_v2")) missing else Reply(body = "[${row("a")}]") }
        assertEquals(listOf("a"), source.fetchNearbyRestaurants(41.6, -93.6).map { it.id })
        assertEquals(listOf("rpc/restaurants_within_radius_v2", "rpc/restaurants_within_radius"), sent.map { it.path })
    }

    @Test
    fun `the nearby table fallback boxes the point before the limit and sorts by distance`() = runBlocking {
        reply = {
            if (it.path.startsWith("rpc/")) {
                missing
            } else {
                Reply(
                    body = "[" + listOf(
                        row("far", ""","latitude":41.70,"longitude":-93.60"""),
                        row("near", ""","latitude":41.601,"longitude":-93.60"""),
                        row("corner", ""","latitude":41.95,"longitude":-94.07"""),
                    ).joinToString(",") + "]",
                )
            }
        }
        assertEquals(listOf("near", "far"), source.fetchNearbyRestaurants(41.6, -93.6, 25.0, 100).map { it.id })
        val table = sent.last()
        // All in one group: the library sends only the first filter per column.
        val box = table.one("and").orEmpty()
        for (part in listOf("latitude.not.is.null", "latitude.gte.41.2", "latitude.lte.41.9", "longitude.gte.-94.0", "longitude.lte.-93.1")) {
            assertTrue(part in box, "$part missing from $box")
        }
        assertEquals("not.is.true", table.one("is_merged"))
    }

    @Test
    fun `a nearest list filters the 200 nearest and keeps the server's order`() = runBlocking {
        reply = { Reply(body = "[${row("b")},${row("a")}]") }
        val page = source.fetchRestaurants(
            RestaurantsQuery(
                sortBy = RestaurantSortOption.NEAREST,
                near = LatLng(41.6, -93.6),
                diets = setOf(RestaurantDiet.HALAL),
            ),
        )
        val call = sent.single()
        assertEquals("rpc/restaurants_within_radius_v2", call.path)
        assertTrue("\"limit_count\":200" in call.body, call.body)
        assertTrue("halal" in call.one("and").orEmpty())
        assertNull(call.query["order"])
        assertEquals(listOf("b", "a"), page.restaurants.map { it.id })
        assertEquals(200, page.nearestPool)
        assertFalse(page.hasMore)
    }

    // endregion

    // region One restaurant

    @Test
    fun `no matching row is not found`() {
        assertThrows(EntityNotFoundException::class.java) { runBlocking { source.fetchRestaurant("gone-cafe") } }
        assertEquals("eq.gone-cafe", sent.single().one("slug"))
    }

    @Test
    fun `a merged row is followed once`() = runBlocking {
        val first = "00000000-0000-4000-8000-000000000001"
        val second = "00000000-0000-4000-8000-000000000002"
        reply = {
            if (it.one("id") == "eq.$first") {
                Reply(body = "[${row(first, ""","merged_into":"$second"""")}]")
            } else {
                // Points back at the first: a loop must not be followed.
                Reply(body = "[${row(second, ""","merged_into":"$first"""")}]")
            }
        }
        assertEquals(second, source.fetchRestaurant(first).id)
        assertEquals(2, sent.size)
    }

    // endregion

    // region Cuisines, dishes, reports

    @Test
    fun `cuisines come from filter_values, or the column when that is missing`() = runBlocking {
        reply = { Reply(body = """[{"value":"Thai"},{"value":"American"},{"value":""}]""") }
        assertEquals(listOf("American", "Thai"), source.fetchAvailableCuisines())
        assertTrue("restaurant_cuisine" in sent.single().body)

        reply = { if (it.path.startsWith("rpc/")) missing else Reply(body = """[{"cuisine":"Pho"},{"cuisine":"Pho"},{"cuisine":null}]""") }
        assertEquals(listOf("Pho"), source.fetchAvailableCuisines())
    }

    @Test
    fun `a missing dish search is null, not an error`() = runBlocking {
        reply = { missing }
        assertNull(source.searchDishes("pho", 20))
    }

    @Test
    fun `a dish row decodes with a text price`() = runBlocking {
        reply = {
            Reply(
                body = """[{"restaurant_id":"r1","restaurant_data":${row("r1")},"item_name":"Pho Tai",""" +
                    """"section_name":"Soups","price":"${'$'}12-15","captured_at":"2026-10-11T18:00:00Z","match_count":4}]""",
            )
        }
        val match = source.searchDishes("pho", 20)!!.single()
        assertEquals("\$12-15", match.priceText)
        assertEquals("menu from Oct 11, 2026", match.menuDateText)
        assertEquals("and 3 more", match.moreText)
    }

    @Test
    fun `a report over the limit carries the server's words`() {
        reply = { Reply(400, """{"code":"54000","message":"You already reported this restaurant today"}""") }
        val error = assertThrows(ReportLimitException::class.java) { runBlocking { source.reportClosed("r1", null) } }
        assertEquals("You already reported this restaurant today", error.message)
    }

    // endregion

    // region Pure parts

    @Test
    fun `prefixTsQuery matches every word and the last as a prefix`() {
        fun plain(text: String) = RestaurantTsQuery(text, websearch = false)
        fun web(text: String) = RestaurantTsQuery(text, websearch = true)
        assertEquals(plain("harb:*"), RestaurantQueryBuilder.prefixTsQuery("harb"))
        assertEquals(plain("zombie & burger:*"), RestaurantQueryBuilder.prefixTsQuery("  zombie   burger "))
        assertEquals(plain("joe & s & tacos:*"), RestaurantQueryBuilder.prefixTsQuery("joe's (tacos)"))
        assertEquals(web("\"exact phrase\""), RestaurantQueryBuilder.prefixTsQuery("\"exact phrase\""))
        assertEquals(web("tacos OR burgers"), RestaurantQueryBuilder.prefixTsQuery("tacos OR burgers"))
        assertEquals(plain("ORanges:*"), RestaurantQueryBuilder.prefixTsQuery("ORanges"))
        assertEquals(web("&!"), RestaurantQueryBuilder.prefixTsQuery("&!"))
        assertNull(RestaurantQueryBuilder.prefixTsQuery("   "))
    }

    @Test
    fun `the shuffle seed turns over at midnight in Des Moines, not at UTC midnight`() {
        val dinner = RestaurantQueryBuilder.rotationSeed(Instant.parse("2026-12-20T23:30:00Z")) // 5:30 PM
        val later = RestaurantQueryBuilder.rotationSeed(Instant.parse("2026-12-21T01:30:00Z")) // 7:30 PM
        val nextDay = RestaurantQueryBuilder.rotationSeed(Instant.parse("2026-12-21T06:30:00Z")) // 12:30 AM
        assertEquals(dinner, later)
        assertEquals(dinner + 1, nextDay)
    }

    // endregion

    // region Openings and closings

    @Test
    fun `the ledger decodes the function's rows, extra columns included`() = runBlocking {
        reply = {
            Reply(
                body = """[{"entry_id":"r1","kind":"closed","restaurant_id":"r1","slug":"r-1","name":"Place","cuisine":null,
                    "city":"Ankeny","location":null,"latitude":null,"longitude":null,"event_date":"2026-12-03",
                    "expected_timeframe":null,"date_basis":"google_closed","listed_at":"2026-01-01T00:00:00+00:00",
                    "source_url":"https://www.google.com/maps/place/?q=place_id:abc"},
                    {"entry_id":"opening-9","kind":"announced","restaurant_id":null,"name":"Soon","event_date":null,
                    "expected_timeframe":"Summer 2027","date_basis":"timeframe","source_url":"https://example.com/a"}]""",
            )
        }

        val rows = source.fetchLedger()!!

        assertEquals("rpc/restaurant_ledger", sent.single().path)
        assertEquals("""{"p_days":365,"p_limit":500}""", sent.single().body)
        assertEquals(listOf("Marked closed Dec 3", "Opening Summer 2027"), rows.map { it.dateText(LocalDate.of(2026, 12, 20)) })
        assertNull(rows[1].restaurantId)
    }

    @Test
    fun `no ledger function is null, and any other failure is an error`() {
        reply = { missing }
        assertNull(runBlocking { source.fetchLedger() })
        reply = { Reply(500, """{"code":"57014","message":"timeout"}""") }
        assertThrows(Exception::class.java) { runBlocking { source.fetchLedger() } }
    }

    // endregion
}

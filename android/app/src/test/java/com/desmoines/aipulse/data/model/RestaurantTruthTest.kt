package com.desmoines.aipulse.data.model

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.time.Instant
import java.time.LocalDate

/** What a restaurant may say about itself: banner, status, links, guide, area and dish rows. */
class RestaurantTruthTest {

    private val place = Restaurant(id = "r1", name = "Harbinger")

    /** Open 11 AM to 10 PM every day of the week. */
    private val daily = Json.parseToJsonElement(
        """{"timeZone":"America/Chicago","periods":[""" + (0..6).joinToString(",") {
            """{"open":{"day":$it,"hour":11,"minute":0},"close":{"day":$it,"hour":22,"minute":0}}"""
        } + "]}",
    )
    private val today = LocalDate.of(2026, 9, 1)
    private val noon = Instant.parse("2026-12-20T18:00:00Z")

    // region Banner

    @Test
    fun `either column can close a place, and permanent wins`() {
        fun label(status: String?, google: String? = null) =
            place.copy(status = status, businessStatus = google).lifecycleLabel(noon)
        assertEquals("Permanently closed", label("closed"))
        assertEquals("Permanently closed", label("open", "CLOSED_PERMANENTLY"))
        assertEquals("Permanently closed", label("temporarily_closed", "CLOSED_PERMANENTLY"))
        assertEquals("Temporarily closed", label("open", "CLOSED_TEMPORARILY"))
        assertEquals("Opening soon", label("opening_soon"))
        assertNull(label("open"))
        assertNull(label("newly_opened"))
        assertNull(label(null))
    }

    @Test
    fun `opening labels name the date, and doubt one that has passed`() {
        fun label(date: String?, timeframe: String? = null) =
            place.copy(status = "opening_soon", openingDate = date, openingTimeframe = timeframe).openingLabel(today)
        assertEquals("Opens Oct 12", label("2026-10-12"))
        assertEquals("Opens Feb 3, 2027", label("2027-02-03"))
        assertEquals("Opens Sep 1", label("2026-09-01"))
        assertEquals("Announced for Aug 30, not confirmed", label("2026-08-30"))
        assertEquals("Opening soon", label(null))
        assertEquals("Opening Fall 2026", label(null, "Fall 2026"))
        assertEquals("Announced for Fall 2025, not confirmed", label(null, "Fall 2025"))
    }

    // endregion

    // region Status lines

    @Test
    fun `an opening place never reads as open`() {
        val opening = place.copy(status = "opening_soon", hoursJson = daily)
        val status = RestaurantStatusText.card(opening, noon)!!
        assertEquals("Opening soon", status.text)
        assertEquals(RestaurantStatusText.Tone.NEUTRAL, status.tone)
    }

    @Test
    fun `an open place shows its closing time in green`() {
        val status = RestaurantStatusText.detail(place.copy(hoursJson = daily), noon)
        assertEquals("Open until 10 PM", status.text)
        assertEquals(RestaurantStatusText.Tone.OPEN, status.tone)
    }

    @Test
    fun `on a holiday regular hours are not confirmed`() {
        val newYear = Instant.parse("2027-01-01T18:00:00Z")
        val open = place.copy(hoursJson = daily)
        val detail = RestaurantStatusText.detail(open, newYear)
        assertEquals("Usual hours: open until 10 PM. New Year's Day hours not confirmed, call ahead.", detail.text)
        assertEquals(RestaurantStatusText.Tone.NEUTRAL, detail.tone)
        assertEquals("Holiday hours, call ahead", RestaurantStatusText.card(open, newYear)!!.text)
    }

    @Test
    fun `a holiday evening opening is not promised that morning`() {
        // 9 AM on Christmas Day 2026; the usual hours are 11 to 10.
        val morning = Instant.parse("2026-12-25T15:00:00Z")
        val open = place.copy(hoursJson = daily)
        val card = RestaurantStatusText.card(open, morning)!!
        assertEquals("Holiday hours, call ahead", card.text)
        assertEquals(RestaurantStatusText.Tone.NEUTRAL, card.tone)
        assertTrue("Holiday hours, call ahead" in open.cardSpokenLabel(morning))
        val detail = RestaurantStatusText.detail(open, morning)
        assertEquals("Usual hours: closed, opens 11 AM. Christmas Day hours not confirmed, call ahead.", detail.text)
        assertEquals(RestaurantStatusText.Tone.NEUTRAL, detail.tone)
    }

    @Test
    fun `an ordinary morning and a holiday night keep their plain lines`() {
        val open = place.copy(hoursJson = daily)
        val ordinary = RestaurantStatusText.card(open, Instant.parse("2026-12-22T15:00:00Z"))!!
        assertEquals("Closed, opens 11 AM", ordinary.text)
        assertEquals(RestaurantStatusText.Tone.CLOSED, ordinary.tone)
        // 11 PM on Christmas Day: the next opening is tomorrow, not today.
        val night = Instant.parse("2026-12-26T05:00:00Z")
        assertEquals("Closed, opens tomorrow 11 AM", RestaurantStatusText.card(open, night)!!.text)
        assertEquals("Closed, opens tomorrow 11 AM", RestaurantStatusText.detail(open, night).text)
        // A closed place is closed whatever the day.
        val shut = open.copy(status = "closed")
        assertEquals("Permanently closed", RestaurantStatusText.card(shut, Instant.parse("2026-12-25T15:00:00Z"))!!.text)
    }

    @Test
    fun `opening later today is told from opening another day`() {
        assertTrue(OpenStatus.Closed("noon").opensLaterToday)
        assertTrue(OpenStatus.Closed("5 PM").opensLaterToday)
        listOf("tomorrow noon", "tomorrow midnight", "Mon 11 AM", null).forEach {
            assertFalse(OpenStatus.Closed(it).opensLaterToday, "$it")
        }
    }

    @Test
    fun `unknown hours say so on the page and nothing on the card`() {
        assertEquals("Hours not listed, call ahead", RestaurantStatusText.detail(place, noon).text)
        assertNull(RestaurantStatusText.card(place, noon))
    }

    @Test
    fun `the card is one sentence with the price in words`() {
        val label = place.copy(
            cuisine = "Asian", priceRange = "$$$", rating = 4.6, city = "Des Moines", hoursJson = daily,
        ).cardSpokenLabel(noon)
        assertEquals("Harbinger, Asian, expensive, rated 4.6 out of 5, Open until 10 PM, Des Moines", label)
        assertFalse("rated" in place.cardSpokenLabel(noon))
    }

    // endregion

    // region Links and rating

    @Test
    fun `menu and booking links are web links only`() {
        assertEquals("https://a.example/menu", place.copy(menuUrl = " https://a.example/menu ").menuLink)
        assertNull(place.copy(menuUrl = "javascript:alert(1)").menuLink)
        assertNull(place.copy(reservationUrl = "tel:5155550100").reserveLink)
        val maps = "https://maps.google.com/?cid=1"
        assertEquals(maps, place.copy(reservable = true, googleMapsUri = maps).reserveLink)
        assertNull(place.copy(reservable = null, googleMapsUri = maps).reserveLink)
        assertEquals(
            "https://book.example/x",
            place.copy(reservable = true, googleMapsUri = maps, reservationUrl = "https://book.example/x").reserveLink,
        )
    }

    @Test
    fun `the rating names Google only when the row does`() {
        assertEquals("4.6 on Google, 312 reviews", place.copy(rating = 4.6, googleReviewCount = 312).ratingLine)
        assertEquals("4.6 on Google, 1 review", place.copy(rating = 4.6, googleReviewCount = 1).ratingLine)
        assertEquals("4.6", place.copy(rating = 4.6).ratingLine)
        assertNull(place.copy(googleReviewCount = 312).ratingLine)
    }

    // endregion

    // region Guide

    @Test
    fun `the guide keeps six trimmed facts and drops blanks`() {
        val facts = listOf(" Patio ", null, "", "  ") + (1..8).map { "Fact $it" }
        val guide = LocalDiningGuide.from(place.copy(geoSummary = "  ", geoKeyFacts = facts), noon)!!
        assertNull(guide.summary)
        assertEquals(listOf("Patio", "Fact 1", "Fact 2", "Fact 3", "Fact 4", "Fact 5"), guide.facts)
    }

    @Test
    fun `there is no guide when it is empty, old, or the place has closed`() {
        val good = place.copy(geoSummary = "Tasting menus.", geoGeneratedAt = "2026-01-10T12:00:00Z")
        assertNotNull(LocalDiningGuide.from(good, noon))
        assertNull(LocalDiningGuide.from(place.copy(geoKeyFacts = listOf(null, " ")), noon))
        assertNull(LocalDiningGuide.from(good.copy(geoGeneratedAt = "2025-12-01T12:00:00Z"), noon))
        assertNull(LocalDiningGuide.from(good.copy(status = "closed"), noon))
    }

    @Test
    fun `the writeup follows the same rules`() {
        val good = place.copy(aiWriteup = "A writeup.", writeupGeneratedAt = "2026-01-10T12:00:00Z")
        assertEquals("A writeup.", good.currentWriteup(noon))
        assertNull(good.copy(writeupGeneratedAt = "2025-12-01T12:00:00Z").currentWriteup(noon))
        assertNull(good.copy(businessStatus = "CLOSED_TEMPORARILY").currentWriteup(noon))
    }

    @Test
    fun `about names its source, and a closed place shows no AI description`() {
        val ai = place.copy(description = " Noodles. ", descriptionSource = "ai")
        assertEquals("Noodles.", ai.aboutText())
        assertEquals("AI-assisted", ai.aboutSource)
        assertNull(ai.copy(status = "closed").aboutText())
        assertEquals("Noodles.", ai.copy(status = "closed", descriptionSource = "google").aboutText())
        assertNull(ai.copy(descriptionSource = null).aboutSource)
    }

    @Test
    fun `a paid placement is spoken as one until it runs out`() {
        val paid = place.copy(isSponsored = true, sponsoredUntil = noon.plusSeconds(60).toString())
        assertTrue(paid.cardSpokenLabel(noon).startsWith("Sponsored, "))
        assertTrue(place.copy(isSponsored = true).isActivelySponsored(noon))
        assertFalse(paid.isActivelySponsored(noon.plusSeconds(61)))
        assertFalse(place.copy(isSponsored = false).isActivelySponsored(noon))
    }

    // endregion

    // region Area

    @Test
    fun `a town matches its city, or the end of an address with no city`() {
        val urbandale = RestaurantArea.URBANDALE
        assertTrue(urbandale.matches(place.copy(city = "urbandale")))
        assertTrue(urbandale.matches(place.copy(location = "2 Main St, Urbandale, IA 50322")))
        assertTrue(urbandale.matches(place.copy(location = "2 Main St, Urbandale")))
        assertFalse(urbandale.matches(place.copy(location = "4000 Urbandale Ave, Des Moines")))
        assertFalse(urbandale.matches(place.copy(city = "Clive", location = "2 Main St, Urbandale")))
        assertFalse(RestaurantArea.DES_MOINES.matches(place.copy(city = "West Des Moines")))
        assertFalse(RestaurantArea.DES_MOINES.matches(place.copy(location = "1 Grand Ave, West Des Moines, IA")))
        assertTrue(RestaurantArea.EAST_VILLAGE.matches(place.copy(latitude = 41.59, longitude = -93.61)))
        assertFalse(RestaurantArea.EAST_VILLAGE.matches(place))
    }

    @Test
    fun `an area's clause is one or member`() {
        assertEquals(
            "city.ilike.\"Clive\",and(city.is.null,or(location.ilike.\"%, Clive\"," +
                "location.ilike.\"%, Clive, IA%\",location.ilike.\"%, Clive, Iowa%\"))",
            RestaurantArea.CLIVE.clause,
        )
        assertEquals(
            "and(latitude.gte.41.583,latitude.lte.41.598,longitude.gte.-93.6165,longitude.lte.-93.6)",
            RestaurantArea.EAST_VILLAGE.clause,
        )
        assertEquals(13, RestaurantArea.entries.size)
    }

    // endregion

    // region Dishes

    private fun dish(id: String, open: Boolean, city: String = "Ankeny") = DishMatch(
        restaurantId = id,
        restaurant = Restaurant(id = id, name = id, city = city, hoursJson = daily.takeIf { open }),
        itemName = "Pho",
    )

    @Test
    fun `open places lead, five at most, in the chosen area`() {
        val matches = listOf(dish("a", false), dish("b", true), dish("c", false, "Clive"), dish("d", true)) +
            (1..4).map { dish("x$it", false) }
        val shown = DishMatch.shown(matches, setOf(RestaurantArea.ANKENY), noon)
        assertEquals(listOf("b", "d", "a", "x1", "x2"), shown.map { it.restaurantId })
    }

    @Test
    fun `a dish with no price says none`() {
        val match = dish("Pho 515", true).copy(capturedAt = "2026-10-11T18:00:00Z")
        assertNull(match.priceText)
        assertNull(match.moreText)
        assertEquals("Pho, menu from Oct 11, 2026, Pho 515, Open until 10 PM", match.spokenLabel(noon))
        assertEquals("$12.50", match.copy(price = JsonPrimitive(12.5)).priceText)
        assertEquals("Market Price", match.copy(price = JsonPrimitive("Market Price")).priceText)
    }

    // endregion
}

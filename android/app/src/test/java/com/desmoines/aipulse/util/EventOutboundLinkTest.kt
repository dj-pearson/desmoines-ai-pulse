package com.desmoines.aipulse.util

import com.desmoines.aipulse.data.model.Event
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.net.URLEncoder
import java.time.Instant

/** The cases of eventOutboundLink in src/lib/__tests__/eventSchema.test.ts. */
class EventOutboundLinkTest {

    private val now = Instant.parse("2026-09-27T15:00:00Z") // 10am CDT
    private val target = "https://www.ticketmaster.com/some-show-waukee-iowa-10-12-2026/event/0600632DE1A4"
    private val redirect = "https://ticketmaster.evyy.net/c/6430290/264167/4272?u=" + URLEncoder.encode(target, "UTF-8")

    private fun event(price: String?, source: String?, affiliate: String? = null) = Event(
        id = "e1", title = "Some Show", date = "2026-10-13T00:00:00Z",
        price = price, sourceUrl = source, affiliateUrl = affiliate,
    )

    private fun link(event: Event) = EventOutboundLink.of(event, now)

    @Test
    fun `a listing is named for its host`() {
        val found = link(event("Varies", "https://www.catchdesmoines.com/event/x/123/"))!!
        assertEquals("Event listing on catchdesmoines.com", found.label)
        assertFalse(found.sellsTickets)
        assertFalse(found.isAffiliate)
    }

    @Test
    fun `a paid price on a ticketing host sells tickets`() {
        assertEquals("Get tickets", link(event("$25", "https://www.ticketmaster.com/e/1"))!!.label)
        assertTrue(link(event("$20-$45", "https://concerts.livenation.axs.com/x"))!!.sellsTickets)
    }

    @Test
    fun `a free or unreadable price does not`() {
        assertEquals("Event listing on eventbrite.com", link(event("Free", "https://www.eventbrite.com/e/1"))!!.label)
        assertFalse(link(event("TBD", "https://seatgeek.com/x"))!!.sellsTickets)
        assertFalse(link(event(null, "https://seatgeek.com/x"))!!.sellsTickets)
    }

    @Test
    fun `a look-alike host is not a ticketer`() {
        assertFalse(link(event("$25", "https://notticketmaster.com/x"))!!.sellsTickets)
    }

    @Test
    fun `no button for an unsafe, broken or missing link`() {
        assertNull(link(event("$25", "javascript:alert(1)")))
        assertNull(link(event("$25", null)))
        assertNull(link(event("$25", " ")))
        assertNull(link(event("$25", target, redirect).copy(sourceUrlBroken = true)))
    }

    @Test
    fun `an affiliate link is judged by where it lands`() {
        val direct = link(event("$35", target, redirect))!!
        assertEquals(redirect, direct.url)
        assertEquals("Get tickets", direct.label)
        assertTrue(direct.isAffiliate)

        val listing = link(event("Varies", "https://www.vibrantmusichall.com/shows", redirect))!!
        assertEquals("Event listing on ticketmaster.com", listing.label)
        assertTrue(listing.isAffiliate)

        // An old row keeps the redirect in source_url.
        val old = link(event("$35", redirect))!!
        assertTrue(old.isAffiliate)
        assertEquals("Get tickets", old.label)
        assertEquals(redirect, old.url)
    }

    @Test
    fun `nobody is sent to buy tickets to a called off or finished show`() {
        for (status in listOf("cancelled", "postponed")) {
            val off = link(event("$25", target).copy(eventStatus = status))!!
            assertEquals("Check the listing", off.label)
            assertFalse(off.sellsTickets)
        }
        val past = link(event("$25", target).copy(date = "2026-09-20T00:00:00Z"))!!
        assertEquals("Event listing on ticketmaster.com", past.label)
    }

    @Test
    fun `only a stated amount is a price`() {
        for (paid in listOf("$10", "$1,250", "$54.40-$89.40", "25", "10 - 20", "Free - $20", "From $20")) {
            assertTrue(EventOutboundLink.isPaid(paid), paid)
        }
        for (not in listOf(null, "", "Free", "$0", "Free - $0", "Varies", "Summer 2026 Pass", "See website")) {
            assertFalse(EventOutboundLink.isPaid(not), "$not")
        }
    }
}

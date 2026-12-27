package com.desmoines.aipulse.util

import com.desmoines.aipulse.data.model.Event
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.time.Instant

/**
 * Event detail's link button: where it goes and what it may promise. A port of
 * eventOutboundLink in src/lib/eventSchema.ts.
 */
data class EventOutboundLink(
    val url: String,
    /** "Get tickets", "Event listing on catchdesmoines.com", or "Check the listing" for an event that is off. */
    val label: String,
    /** True only when the label promises tickets. */
    val sellsTickets: Boolean,
    /** An affiliate link, which needs the disclosure beside it. */
    val isAffiliate: Boolean,
) {
    companion object {
        /** Shown next to every affiliate link: the web's sentence. */
        const val AFFILIATE_DISCLOSURE =
            "Affiliate link: we may earn a commission if you buy tickets, at no extra cost to you."

        /** Redirect hosts that carry the real destination in `u`. */
        private val AFFILIATE_REDIRECT_HOSTS = setOf("ticketmaster.evyy.net")

        /**
         * Hosts that sell tickets for what they list: the host itself or a
         * subdomain. androidEventDetailParity.test.ts fails when this and the
         * web's TICKETING_HOSTS differ.
         */
        val TICKETING_HOSTS = listOf(
            "ticketmaster.com",
            "seatgeek.com",
            "etix.com",
            "eventbrite.com",
            "axs.com",
            "iowawild.com",
            "theiowabarnstormers.com",
            "milb.com",
            "iowa.gleague.nba.com",
        )

        /**
         * Null when there is no usable link: none at all, not a web link, or
         * one the link checker found broken.
         *
         * "Get tickets" needs a stated paid price, a ticketing host and an
         * event still to come. An affiliate link is preferred, and judged by
         * where it lands rather than by the tracking domain.
         */
        fun of(event: Event, now: Instant = Instant.now()): EventOutboundLink? {
            if (event.sourceUrlBroken == true) return null
            val source = webUrl(event.sourceUrl)
            val ownAffiliate = webUrl(event.affiliateUrl)
            val affiliate = ownAffiliate ?: source?.takeIf(::isAffiliateRedirect)
            val url = affiliate ?: source ?: return null
            val host = hostOf(affiliateTarget(url) ?: url)

            val calledOff = event.status.isCalledOff
            val sells = isPaid(event.price) && isTicketingHost(host) &&
                !calledOff && !EventPastState.isPast(event, now)
            return EventOutboundLink(
                // As stored: re-encoding a tracking link could change it.
                url = (if (ownAffiliate != null) event.affiliateUrl else event.sourceUrl).orEmpty().trim(),
                label = when {
                    calledOff -> "Check the listing"
                    sells -> "Get tickets"
                    else -> "Event listing on $host"
                },
                sellsTickets = sells,
                isAffiliate = affiliate != null,
            )
        }

        /** Null for anything but http and https. */
        private fun webUrl(raw: String?): HttpUrl? = raw?.trim()?.toHttpUrlOrNull()

        private fun hostOf(url: HttpUrl): String = url.host.removePrefix("www.")

        private fun isTicketingHost(host: String): Boolean =
            TICKETING_HOSTS.any { host == it || host.endsWith(".$it") }

        private fun isAffiliateRedirect(url: HttpUrl): Boolean = hostOf(url) in AFFILIATE_REDIRECT_HOSTS

        /** Where an affiliate redirect lands, or null when it is not one. */
        private fun affiliateTarget(url: HttpUrl): HttpUrl? =
            if (isAffiliateRedirect(url)) webUrl(url.queryParameter("u")) else null

        /**
         * A stated amount above zero, as parseEventPrice in
         * src/lib/eventOffers.ts calls "fixed" or "range". A number counts only
         * after "$", or when the whole price is a number or a numeric range, so
         * "Summer 2026 Pass" is not a $2,026 ticket.
         */
        fun isPaid(price: String?): Boolean {
            val raw = price.orEmpty()
            val tagged = amounts(TAGGED_AMOUNT, raw)
            if (tagged.isNotEmpty()) return tagged.any { it > 0 }
            val bare = raw.trim().replace(",", "")
            return WHOLE_NUMBER.matches(bare) && amounts(NUMBER, bare).any { it > 0 }
        }

        private fun amounts(pattern: Regex, s: String): List<Double> = pattern.findAll(s)
            .mapNotNull { m -> m.value.filter { it in '0'..'9' || it == '.' }.toDoubleOrNull() }
            .filter { it <= MAX_PLAUSIBLE_PRICE }
            .toList()

        /** Above this the number is a year or a phone number, not a price. */
        private const val MAX_PLAUSIBLE_PRICE = 100_000.0

        private val TAGGED_AMOUNT = Regex("""\$\s*[0-9][0-9,]*(\.[0-9]{1,2})?""")
        private val NUMBER = Regex("""[0-9]+(\.[0-9]{1,2})?""")
        private val WHOLE_NUMBER = Regex("""${NUMBER.pattern}(\s*[-\u2010-\u2015]\s*${NUMBER.pattern})?""")
    }
}

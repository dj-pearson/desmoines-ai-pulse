/**
 * SECURITY: verify_jwt = false
 * Reason: Background data ingestion job that crawls external sources without user session context
 * Alternative measures: URL validation against allowlist, domain exclusion list prevents scraping restricted sites
 * Risk level: MEDIUM
 */
import "https://deno.land/x/xhr@0.1.0/mod.ts";
import { parseEventDateTime } from "../_shared/eventDateTime.ts";
import { stripAiLabels } from "../_shared/aiText.ts";
import { renderExtractionPrompt, contentWindowFor } from "../_shared/prompts/index.ts";
import { fetchWithTimeout } from "../_shared/fetchWithTimeout.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { format as dateFnsFormat } from "https://esm.sh/date-fns@3.6.0";
import { scrapeUrls } from "../_shared/scraper.ts";
import { getAIConfig, buildClaudeRequest, getClaudeHeaders, getAnthropicApiKey, extractClaudeText } from "../_shared/aiConfig.ts";
import { validateURLForSSRF } from "../_shared/validation.ts";
import { checkRateLimitPersistent } from "../_shared/rateLimit.ts";
import { tryDomainAdapter } from "../_shared/domain-adapters/index.ts";
import { findKnownVenue, ingestCoordinates, type KnownVenue } from "../_shared/knownVenues.ts";
import { loadDoNotIngest, withoutDoNotIngest } from "../_shared/restaurantDoNotIngest.ts";
import { extractEventsFromJsonLd } from "../_shared/jsonLdEvents.ts";
import { requireAdminOrApiKey } from "../_shared/apiKeyAuth.ts";
import { fetchAndStoreImage, CONTENT_TYPE_MAP } from "../_shared/imageStorage.ts";
import {
  DEFAULT_CONTENT_BUDGET,
  prepareContentForExtraction,
  SPORTS_CONTENT_BUDGET,
} from "../_shared/htmlContentWindow.ts";
import { isBetterSourceUrl, isCatchListingUrl, linkCatchItems } from "../_shared/sourceLinks.ts";
import { imageChoice, resolveEventImage } from "../_shared/venueImage.ts";
import { fillMissingPrice } from "../_shared/eventPriceFill.ts";
import { runJob } from "../_shared/jobRunner.ts";
import {
  ExistingRowIndex,
  competitorTitle,
  isNameKeyed,
  planReads,
  rowName,
} from "./existingRows.ts";
import { normalizeCategory } from "../_shared/eventCategories.ts";
import { statusToWrite, writeEventStatuses, type EventStatus } from "../_shared/eventStatus.ts";
import { checkEventTitle } from "../_shared/scheduleTitleGuard.ts";
import {
  centralCalendarDate,
  createDedupIndex,
  findIgnoringStatusNotice,
  generateEventFingerprint,
  type DedupIndex,
} from "../_shared/eventDedup.ts";
import { dedupWindow, loadExistingEvents, type ExistingEventRow } from "../_shared/existingEvents.ts";
import {
  decideExtraction,
  hashExtractionWindow,
  JSONLD_SUFFICIENT,
  readPageFingerprint,
  recordExtraction,
  recordSkip,
  type PageFingerprint,
} from "../_shared/pageFingerprint.ts";
import { serviceKey } from "../_shared/supabaseKeys.ts";

// BEGIN pure: restaurantFacts
// Self-contained on purpose (no imports, no module state):
// _tests/restaurant-ingest-honesty.test.ts lifts this block out of the file and
// runs it, because importing index.ts would start the server.
//
// WEB-BE-068. A restaurant row holds what the page said, or null. This path
// used to write "American", "Des Moines, IA" and "$$" when the page said
// nothing, and the model's rating when it said something, and the detail page
// shows cuisine, price and rating as facts (the rating as a Google rating).
// ai-crawler was fixed for the same defect; this is the same rule here.

/** The scraped item as the model returned it: any key may be missing or not a string. */
export type ScrapedRestaurant = Record<string, unknown>;

export interface RestaurantFacts {
  cuisine: string | null;
  location: string | null;
  rating: null;
  price_range: string | null;
  description: string | null;
  phone: string | null;
  website: string | null;
}

export function restaurantFacts(item: ScrapedRestaurant): RestaurantFacts {
  const sourcedText = (value: unknown, max: number): string | null => {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    return trimmed ? trimmed.substring(0, max) : null;
  };
  return {
    cuisine: sourcedText(item.cuisine, 100),
    location: sourcedText(item.location, 200),
    // Never the model's number: no column records whose rating it was.
    rating: null,
    price_range: sourcedText(item.price_range, 20),
    description: sourcedText(item.description, 500),
    phone: sourcedText(item.phone, 20),
    website: sourcedText(item.website, 200),
  };
}
// END pure: restaurantFacts

/** Rows per insert statement. One statement per event was a round trip each;
 *  one statement for everything lets a single bad row refuse the rest. */
const INSERT_CHUNK = 50;

// Marker time for events without specific times (7:31:58 PM Central)

// Sports schedule domains - use domain-specific prompt and ticket URL handling
const SPORTS_SCHEDULE_DOMAINS = [
  "milb.com/iowa",
  "iowawild.com",
  "theiowabarnstormers.com",
  "iowa.gleague.nba.com",
];

function isSportsScheduleDomain(url: string): boolean {
  const lower = url.toLowerCase();
  return SPORTS_SCHEDULE_DOMAINS.some((d) => lower.includes(d));
}

interface ScrapRequest {
  url: string;
  category: string;
  /**
   * ACCEPTED AND IGNORED (WEB-BE-046). There is no multi-page crawl here:
   * urlsToScrape is always [url]. The field stays because removing a request
   * field is a contract change (CLAUDE.md, Supabase Edge Functions) and the
   * shipped callers send it; a caller that wants more than one page should
   * call this function once per page, or use skipEvents/batchSize to page
   * through what one page yielded.
   */
  maxPages?: number;
  scraperBackend?: 'browserless' | 'puppeteer' | 'playwright' | 'firecrawl' | 'fetch'; // Allow backend override
  // Batching parameters for processing events in smaller chunks
  batchSize?: number; // Max events to process per request (default: 5)
  skipEvents?: number; // Number of events to skip (for pagination through large result sets)
  skipVisitWebsite?: boolean; // Skip fetching Visit Website URLs (faster, uses catchdesmoines URLs)
  /** Run the model even when the page is unchanged since its last clean run
   *  (see _shared/pageFingerprint.ts). Optional; absent means false. */
  forceExtract?: boolean;
}

// NO DEFAULT CAP (WEB-BE-046). This constant was 5, and applying it as a
// default when the request omits batchSize would have capped every scrape at
// five items - a severe ingestion regression, because the parameter was never
// applied so a scrape has always written everything it extracted. An unset
// batchSize therefore means "all of them"; 5 was a value nobody ever ran.

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

// Initialize Supabase client
const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
const supabaseKey = serviceKey();

const supabase = createClient(supabaseUrl, supabaseKey);

// WEB-BE-050. The cache, the query and the matcher wrapper used to live here,
// privately, which is why this was the only ingestion path that set
// coordinates on an event - ai-crawler set none. They are in
// _shared/knownVenues.ts now and both paths use them.
//
// The local name is kept so the ~12 call sites below read unchanged; the
// behaviour is identical, including the deliberately loud log on a refused
// match (a source that stops matching at all is worth noticing, and this is
// the only place it is visible).
type KnownVenueData = KnownVenue;
const findMatchingKnownVenue = (venueName: string) => findKnownVenue(supabase, venueName);

function getSportsSchedulePrompt(url: string, content: string): string {
  const now = new Date();
  const currentDate = dateFnsFormat(now, "MMMM d, yyyy");

  let teamName = "Des Moines Sports Team";
  let venue = "Des Moines, IA";
  let defaultTicketBase = "";

  const lower = url.toLowerCase();
  if (lower.includes("milb.com/iowa")) {
    teamName = "Iowa Cubs";
    venue = "Principal Park";
    defaultTicketBase = "https://www.milb.com/iowa/tickets";
  } else if (lower.includes("iowawild.com")) {
    teamName = "Iowa Wild";
    venue = "Wells Fargo Arena";
    defaultTicketBase = "https://www.iowawild.com/tickets";
  } else if (lower.includes("theiowabarnstormers.com")) {
    teamName = "Iowa Barnstormers";
    venue = "Wells Fargo Arena";
    defaultTicketBase = "https://theiowabarnstormers.com/tickets";
  } else if (lower.includes("iowa.gleague.nba.com")) {
    teamName = "Iowa Wolves";
    venue = "Wells Fargo Arena";
    defaultTicketBase = "https://iowa.gleague.nba.com/tickets";
  }

  // The prompt text lives in _shared/prompts/eventExtraction.json so the hub
  // renders the identical one. The team lookup above stays here: it is logic,
  // not text, and it is what the placeholders are filled from.
  return renderExtractionPrompt("events-sports", {
    URL: url,
    CURRENT_DATE: currentDate,
    CONTENT: content.substring(0, contentWindowFor("events-sports")),
    TEAM_NAME: teamName,
    VENUE: venue,
    DEFAULT_TICKET_BASE: defaultTicketBase,
  });
}

serve(async (req) => {
  // Handle CORS preflight requests
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  const authFailure = await requireAdminOrApiKey(req, corsHeaders);
  if (authFailure) return authFailure;

  // Rate limiting: 10 requests per 15 minutes (SEC-022), persistent across cold
  // starts - and NOT applied to internal callers (WEB-BE-047).
  //
  // The limit is keyed by client IP. scrape-events invokes this function once
  // per scraping job from a single egress address and there are 15 seeded jobs,
  // so the scraper was spending its own budget on itself: the eleventh job of a
  // run got a 429, which is the "Edge Function returned a non-2xx status code"
  // that every job_results entry carried on the days every source failed.
  const rateLimit = await checkRateLimitPersistent(req, {
    endpoint: 'firecrawl-scraper',
    max: 10,
    message: 'Scraper rate limit exceeded.',
    exemptInternal: true,
  });
  if (!rateLimit.success && rateLimit.response) {
    return rateLimit.response;
  }

  try {
    if (req.method !== "POST") {
      return new Response(JSON.stringify({ error: "Method not allowed" }), {
        status: 405,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const {
      url,
      category,
      scraperBackend,
      batchSize,
      skipEvents = 0,
      skipVisitWebsite = false,
      forceExtract = false,
    }: ScrapRequest = await req.json();

    console.log(`📦 Batch settings: size=${batchSize ?? 'all'}, skip=${skipEvents}, skipVisitWebsite=${skipVisitWebsite}`);

    if (!url || !category) {
      return new Response(
        JSON.stringify({ error: "URL and category are required" }),
        {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    // SSRF validation: prevent requests to private/internal addresses
    const ssrfCheck = validateURLForSSRF(url);
    if (!ssrfCheck.valid) {
      return new Response(
        JSON.stringify({ error: `URL rejected: ${ssrfCheck.error}` }),
        {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    // NOT "(max N pages)". This said so while scraping exactly one, two lines
    // above a log that says "Will scrape 1 pages" (WEB-BE-046).
    console.log(`🚀 Starting scrape of ${url} for ${category} using ${scraperBackend || 'default backend'}`);

    // Try a domain-specific API adapter first (e.g. statsapi.mlb.com for Iowa
    // Cubs, SeatGeek Platform API). If it returns items, skip scrape + Claude.
    const adapterResult = await tryDomainAdapter(url, category);

    // The adapter (when matched) hands back items directly; otherwise we
    // fall through to scraping the single URL the user supplied.
    const urlsToScrape: string[] = adapterResult ? [] : [url];

    console.log(`📄 Will scrape ${urlsToScrape.length} pages`);

    const allExtractedItems: any[] = adapterResult ? [...adapterResult.items] : [];

    if (adapterResult) {
      console.log(`🎯 Using ${adapterResult.adapter} adapter — bypassing scrape + Claude (${adapterResult.items.length} items)`);
    }

    // Scrape URLs using universal scraper (supports Puppeteer/Playwright/Firecrawl)
    // When the adapter handled it, urlsToScrape is empty and this is a no-op.
    const scrapeResults = await scrapeUrls(urlsToScrape, {
      backend: scraperBackend,
      waitTime: 5000,
      timeout: 30000,
    }, 2); // Scrape 2 URLs at a time

    // Why the model was not called, when it was not. Reported in the response
    // and the run ledger, so the saving is measured rather than asserted.
    let modelSkipped: 'jsonld' | 'unchanged' | null = null;
    // Pages the model read this run, recorded after the write only if the write
    // was clean - a partial write must not teach the next run to skip.
    const extractedPages: Array<{ url: string; hash: string; previous: PageFingerprint | null; items: number }> = [];

    // Process each result
    for (let i = 0; i < scrapeResults.length; i++) {
      const result = scrapeResults[i];
      const currentUrl = urlsToScrape[i];
      
      console.log(`🌐 Processing: ${currentUrl}`);
      
      if (!result.success) {
        console.error(`❌ Scraping error for ${currentUrl}: ${result.error}`);
        continue;
      }

      const rawContent = result.markdown || result.text || result.html || '';

      console.log(`📄 ${result.backend} returned ${rawContent.length} characters (took ${result.duration}ms)`);

      if (!rawContent || rawContent.length < 100) {
        console.error(`❌ No usable content returned from ${currentUrl}`);
        continue;
      }

      // Every prompt below slices `content.substring(0, 15000)` — i.e. the FRONT
      // of the page. On a long calendar the events sit past that, so the model
      // was being handed nav and hero copy and reporting "no events". Window on
      // the densest run of event signals instead. `isHtml` is only true when we
      // fell back to raw HTML (markdown/text are already tag-free), so the
      // HTML-specific chrome stripping is not applied to markdown.
      const usedHtml = !result.markdown && !result.text && !!result.html;
      const content = prepareContentForExtraction(rawContent, {
        budget: isSportsScheduleDomain(currentUrl)
          ? SPORTS_CONTENT_BUDGET
          : DEFAULT_CONTENT_BUDGET,
        isHtml: usedHtml,
        label: currentUrl,
      });

      // Structured-data pre-pass: pull schema.org/Event JSON-LD straight from the
      // page HTML. This is the most reliable, site-agnostic event signal (used by
      // Eventbrite, "The Events Calendar", Squarespace, Ticketmaster, etc.) and
      // was previously ignored, which is a big reason non-catchdesmoines sites
      // returned nothing. These items carry exact ISO dates and canonical URLs, so
      // they need no LLM guessing. They flow into the SAME dedupe/insert pipeline
      // as the Claude items; duplicates collapse on (title, venue) downstream.
      let jsonLdCount = 0;
      if (category === 'events' && result.html) {
        try {
          const jsonLdEvents = extractEventsFromJsonLd(result.html, currentUrl);
          jsonLdCount = jsonLdEvents.length;
          if (jsonLdEvents.length > 0) {
            console.log(`🧩 JSON-LD structured data yielded ${jsonLdEvents.length} events from ${currentUrl}`);
            allExtractedItems.push(...linkCatchItems(jsonLdEvents, result.html, currentUrl));
          }
        } catch (jsonLdError) {
          console.error(`⚠️ JSON-LD extraction failed for ${currentUrl}:`, jsonLdError);
        }
      }

      // TIER 2 WAS NOT A SHORT-CIRCUIT. A page whose JSON-LD had already given
      // up every event with an exact ISO date and its own URL was sent to the
      // model anyway, and the model's fuzzier copies went through dedup
      // beside the exact ones. Enough structured events now ends it here.
      let fingerprint: { hash: string; previous: PageFingerprint | null } | null = null;
      if (category === 'events') {
        if (jsonLdCount >= JSONLD_SUFFICIENT) {
          console.log(`🧩 ${jsonLdCount} JSON-LD events on ${currentUrl}; not calling the model`);
          modelSkipped = 'jsonld';
          continue;
        }

        // An unchanged page since the last clean run gets no model call.
        const hash = await hashExtractionWindow(content);
        const previous = await readPageFingerprint(supabase, currentUrl);
        const decision = decideExtraction(previous, hash, new Date(), { force: forceExtract });
        if (!decision.extract && previous) {
          console.log(
            `♻️ ${currentUrl} unchanged since ${previous.last_extracted_at} ` +
            `(${previous.items_found} item(s) then); not calling the model`,
          );
          await recordSkip(supabase, previous, new Date());
          modelSkipped = 'unchanged';
          continue;
        }
        console.log(`🔎 Extracting ${currentUrl}: ${decision.reason}`);
        fingerprint = { hash, previous };
      }
      const itemsBeforePage = allExtractedItems.length;

      // Extract events using Claude AI for this page
      const claudeApiKey = getAnthropicApiKey();
      
      if (!claudeApiKey) {
        console.error(`❌ Claude API key not found`);
        break; // Exit loop if no API key
      }

      // Current date, resolved live in Central Time. Previously this prompt
      // hardcoded "July 30, 2025", which made Claude stamp any bare month/day
      // ("August 15") with the year 2025 — after which the real-time future
      // filter below silently dropped it as a past event. That single bug is a
      // large part of why non-catchdesmoines sites returned "no events."
      const nowCentralStr = new Date().toLocaleDateString("en-US", {
        timeZone: "America/Chicago",
        month: "long",
        day: "numeric",
        year: "numeric",
      });
      const currentYearStr = new Date().toLocaleDateString("en-US", {
        timeZone: "America/Chicago",
        year: "numeric",
      });

      // Generate category-specific prompts
      // Use sports schedule prompt for Iowa Cubs, Iowa Wild, Iowa Barnstormers, Iowa Wolves
      // DMI-007: the prompt TEXT is in _shared/prompts/eventExtraction.json,
      // rendered identically by the hub. Which prompt a url gets is still
      // decided here, because that is logic rather than text.
      const prompts = {
        events: isSportsScheduleDomain(currentUrl)
          ? getSportsSchedulePrompt(currentUrl, content)
          : renderExtractionPrompt("events", {
            URL: currentUrl,
            CURRENT_DATE: nowCentralStr,
            CURRENT_YEAR: currentYearStr,
            CONTENT: content.substring(0, contentWindowFor("events")),
          }),
        restaurants: renderExtractionPrompt("restaurants", {
          URL: currentUrl,
          CONTENT: content.substring(0, contentWindowFor("restaurants")),
        }),
      };

      const selectedPrompt = prompts[category as keyof typeof prompts] || prompts.events;

      console.log(`🤖 Sending ${content.length} characters to Claude AI for ${currentUrl}`);

      // Use centralized AI configuration
      const aiConfig = await getAIConfig(supabaseUrl, supabaseKey);
      const claudeHeaders = await getClaudeHeaders(claudeApiKey, supabaseUrl, supabaseKey);
      const claudeRequestBody = await buildClaudeRequest(
        [{ role: "user", content: selectedPrompt }],
        {
          supabaseUrl,
          supabaseKey,
          customMaxTokens: 6000,
          customTemperature: 0.1,
        }
      );

      const claudeResponse = await fetchWithTimeout(aiConfig.api_endpoint, {
        method: "POST",
        headers: claudeHeaders,
        body: JSON.stringify(claudeRequestBody),
      }, 60_000);

      if (!claudeResponse.ok) {
        const errorText = await claudeResponse.text();
        console.error(`❌ Claude API error for ${currentUrl}: ${claudeResponse.status} - ${errorText}`);
        continue; // Skip this page
      }

      const claudeData = await claudeResponse.json();
      // content[0] can be a thinking block; read the first text block.
      const extracted = extractClaudeText(claudeData);
      const responseText = extracted.ok ? extracted.text.trim() : undefined;

      console.log(`🔍 Claude response length for ${currentUrl}: ${responseText?.length || 0}`);

      if (!responseText) {
        console.error(`❌ No response text from Claude API for ${currentUrl}`);
        continue; // Skip this page
      }

      // Parse Claude's response
      let pageItems = [];
      try {
        // Extract JSON from the response
        let jsonMatch = responseText.match(/\[[\s\S]*\]/);
        
        if (!jsonMatch) {
          // Try to find JSON in code blocks
          jsonMatch = responseText.match(/```json\s*(\[[\s\S]*?\])\s*```/) ||
                     responseText.match(/```\s*(\[[\s\S]*?\])\s*```/);
          if (jsonMatch) jsonMatch[0] = jsonMatch[1];
        }
        
        if (!jsonMatch) {
          console.error(`❌ No JSON array found in Claude response for ${currentUrl}`);
          continue; // Skip this page
        }
        
        pageItems = JSON.parse(jsonMatch[0]);
        
        if (!Array.isArray(pageItems)) {
          console.error(`❌ Parsed data is not an array for ${currentUrl}: ${typeof pageItems}`);
          pageItems = [];
        }
        
        console.log(`🤖 AI extracted ${pageItems.length} ${category} items from ${currentUrl}`);
        allExtractedItems.push(
          ...(category === 'events' ? linkCatchItems(pageItems, result.html ?? '', currentUrl) : pageItems),
        );
        if (fingerprint) {
          extractedPages.push({
            url: currentUrl,
            hash: fingerprint.hash,
            previous: fingerprint.previous,
            items: allExtractedItems.length - itemsBeforePage + jsonLdCount,
          });
        }
        
      } catch (parseError) {
        console.error(`❌ Could not parse AI response JSON for ${currentUrl}:`, parseError);
        continue; // Skip this page
      }
    }

    console.log(`🎯 Total ${category} extracted from all pages: ${allExtractedItems.length}`);

    // For events category, filter out past events.
    //
    // By the CENTRAL calendar day, read through the same parser the insert
    // uses. This did `new Date(item.date).setHours(0)` on a runtime whose zone
    // is UTC, so "today" began at 7pm the previous evening in Des Moines and a
    // naive "2026-09-21 20:00:00" was read as UTC. Undated and unparseable
    // items still pass here; the insert below drops them with a named warning.
    let filteredItems = allExtractedItems;
    if (category === 'events') {
      const todayCentral = centralCalendarDate(new Date());
      filteredItems = allExtractedItems.filter(item => {
        if (!item.date) return true;
        const parsed = parseEventDateTime(String(item.date));
        if (!parsed?.event_start_utc) return true;
        return centralCalendarDate(parsed.event_start_utc) >= todayCentral;
      });

      // SEO-031. A page heading ("Schedule") or a bare team name ("Iowa Cubs")
      // is not an event; both reached the public calendar from milb.com/iowa.
      // See _shared/scheduleTitleGuard.ts.
      const teamSchedule = isSportsScheduleDomain(url);
      filteredItems = filteredItems.filter((item) => {
        const verdict = checkEventTitle(item.title, teamSchedule);
        if (!verdict.ok) console.warn(`⚠️ Skipping event: ${verdict.reason} (${url})`);
        return verdict.ok;
      });
    }

    console.log(`🕒 After filtering: ${filteredItems.length} items (removed ${allExtractedItems.length - filteredItems.length} items)`);

    // Track batch processing info for response
    // WEB-BE-046. THE THREE NUMBERS BELOW WERE ALWAYS ZERO. batchInfo was a
    // const object literal that nothing ever mutated, so every response
    // reported processedStart: 0, processedEnd: 0, processedCount: 0,
    // remainingEvents: 0 and nextSkipEvents: null - on a run that had just
    // inserted forty events. A caller trying to page through a large listing
    // read nextSkipEvents: null and stopped after the first request.
    //
    // `skipEvents` and `batchSize` were parsed off the request, logged, echoed
    // back in the response, and never applied: the insert loop declared its own
    // `const batchSize = 10` that shadowed the request's. So all three request
    // fields were documented, accepted and ignored.
    //
    // They are implemented rather than removed. Removing a request field is a
    // contract change (CLAUDE.md, Supabase Edge Functions) and these are the
    // pagination a caller needs for a listing bigger than one invocation can
    // process.
    const processedStart = Math.max(0, Math.min(skipEvents, filteredItems.length));
    const effectiveBatchSize =
      typeof batchSize === 'number' && batchSize > 0 ? batchSize : filteredItems.length;
    const processedEnd = Math.min(processedStart + effectiveBatchSize, filteredItems.length);
    const batchInfo = {
      totalEvents: filteredItems.length,
      processedStart,
      processedEnd,
      remainingEvents: filteredItems.length - processedEnd,
      visitWebsiteExtracted: 0,
      skippedVisitWebsite: skipVisitWebsite,
    };

    // For sports schedule events: ensure source_url (ticket link) is set
    if (category === 'events' && isSportsScheduleDomain(url) && filteredItems.length > 0) {
      const lower = url.toLowerCase();
      const defaultTicketUrl =
        lower.includes("milb.com/iowa") ? "https://www.milb.com/iowa/tickets" :
        lower.includes("iowawild.com") ? "https://www.iowawild.com/tickets" :
        lower.includes("theiowabarnstormers.com") ? "https://theiowabarnstormers.com/tickets" :
        lower.includes("iowa.gleague.nba.com") ? "https://iowa.gleague.nba.com/tickets" : url;

      for (let i = 0; i < filteredItems.length; i++) {
        const item = filteredItems[i];
        if (!item.source_url || !item.source_url.startsWith("http")) {
          item.source_url = item.ticket_url?.startsWith("http") ? item.ticket_url : defaultTicketUrl;
        }
      }
      console.log(`🏟️ Sports schedule: Set source_url (ticket links) for ${filteredItems.length} events`);
    }

    // Get appropriate table name and process items
    const tableMapping = {
      events: 'events',
      restaurants: 'restaurants', 
      playgrounds: 'playgrounds',
      restaurant_openings: 'restaurant_openings',
      attractions: 'attractions',
      competitor_analysis: 'competitor_content'
    };

    // The slice the request actually asked for. Applied here rather than inside
    // the loop so that every count below - inserted, duplicates, errors - is
    // about the same set of items the response says it processed.
    const sliceToWrite = filteredItems.slice(batchInfo.processedStart, batchInfo.processedEnd);
    console.log(
      `📦 Writing items ${batchInfo.processedStart}-${batchInfo.processedEnd} of ${batchInfo.totalEvents} ` +
      `(${batchInfo.remainingEvents} remaining)`,
    );

    const tableName = tableMapping[category as keyof typeof tableMapping] || 'events';
    let insertedCount = 0;
    let updatedCount = 0;
    const imageChoices = { venue_default: 0, source_image: 0, none: 0 };
    // WEB-BE-043: counted, not just skipped. Duplicates were the one outcome
    // this function never reported, and "extracted 40, inserted 0" reads as a
    // broken source when it may only mean the page has not changed.
    //
    // It OVERLAPS with updatedCount on purpose: an event that already exists is
    // a duplicate, and the events branch below may also heal its image or
    // upgrade its source_url, which is a real write. So the three counts do not
    // partition `totalFound`, and nothing downstream assumes they do - the
    // zero-result rule reads `inserted`, the error-rate rule reads `errors`.
    let duplicateCount = 0;
    const errors: unknown[] = [];

    // WEB-FEAT-103: a place on the do-not-ingest list (an admin hid it, or it
    // is blocked in the Places tools) is never written. A failed read of the
    // list refuses every restaurant row in this run instead of writing them
    // unchecked.
    const doNotIngest = tableName === 'restaurants' ? await loadDoNotIngest(supabase) : null;
    if (doNotIngest?.error) errors.push({ message: `do-not-ingest list unavailable: ${doNotIngest.error}` });
    const { kept: itemsToWrite, refused: doNotIngestRefused } = !doNotIngest
      ? { kept: sliceToWrite, refused: [] as string[] }
      : doNotIngest.list
        ? withoutDoNotIngest(doNotIngest.list, sliceToWrite)
        : { kept: [], refused: [] as string[] };
    if (doNotIngestRefused.length > 0) {
      console.log(`Skipped ${doNotIngestRefused.length} restaurant(s) on the do-not-ingest list: ${doNotIngestRefused.join(', ')}`);
    }

    // WEB-BE-043. One ledger row per scrape, keyed by the host being scraped -
    // this function is invoked per URL, so the host IS the source. Without it a
    // source that stops producing events is invisible: the run still returns
    // 200 with inserted: 0, which is also what a quiet week looks like.
    const sourceKey = (() => {
      try { return new URL(url).hostname; } catch { return url; }
    })();
    const job = await runJob("firecrawl-scraper", async (ctx) => {
    // ONE READ, THEN THE SHARED DEDUP (WEB-BE-036, eventDedup.ts).
    //
    // This used to ask the database once per item for a row with the same
    // title and venue - with no date. Night two of a three-night run matched
    // night one and was never inserted, although the unique key has allowed it
    // since 20260902000006. It was also the only writer not using
    // _shared/eventDedup.ts, so a title the hub would have collapsed ("X" vs
    // "X: The Tour") was inserted twice here. Now the existing rows around the
    // dates being written are read once, and every item is judged by the same
    // four tiers ingest-events uses.
    let dedupIndex: DedupIndex<ExistingEventRow> | null = null;
    const pendingEventRows: Record<string, unknown>[] = [];
    const pendingIds = new Set<string>();
    // Cancelled or postponed, by row id; written after the inserts (WEB-BE-082).
    const calledOff = new Map<string, EventStatus>();
    if (category === 'events' && itemsToWrite.length > 0) {
      const window = dedupWindow(
        itemsToWrite
          .map((item) => (item.date ? parseEventDateTime(String(item.date))?.event_start_utc : null))
          .filter((d): d is Date => d instanceof Date),
      );
      // A failed read refuses the write (it throws, and runJob records the run
      // as failed). Treating it as "nothing exists" would insert every item.
      dedupIndex = createDedupIndex(window ? await loadExistingEvents(supabase, window) : []);
      console.log(`🧮 Dedup index: ${dedupIndex.size} existing event(s) around the dates being written`);
    }

    // THE SAME FOR EVERY OTHER CATEGORY (WEB-BE-046 AC2). These asked the
    // database once per item for a row with the same name, and competitor
    // content also looked its competitor up once per item although the URL -
    // and so the answer - is fixed for the run. Now the competitor is read once
    // and the existing rows in batched `.in()` reads (existingRows.ts). A
    // failed read is kept and fails every item's check below, which skips the
    // item: the policy the per-item read had (WEB-BE-048).
    let competitorId: string | null = null;
    if (category === 'competitor_analysis' && itemsToWrite.length > 0) {
      const { data: competitor } = await supabase
        .from('competitors')
        .select('id')
        .eq('website_url', url)
        .single();
      competitorId = competitor?.id || null;
    }
    let existingRows: ExistingRowIndex<Record<string, unknown>> | null = null;
    let existingRowsError: { message?: string } | null = null;
    if ((isNameKeyed(category) || category === 'competitor_analysis') && itemsToWrite.length > 0) {
      const keyField = isNameKeyed(category) ? 'name' : 'title';
      const keys = itemsToWrite.map((item) =>
        isNameKeyed(category) ? rowName(category, item) : competitorTitle(item)
      );
      const { batches, singles } = planReads(keys);
      const found: Record<string, unknown>[] = [];
      // The competitor scope is applied straight after .from(tableName) so
      // check-schema-usage reads competitor_id against competitor_content, not
      // against the competitors lookup above (its chain runs to the next .from).
      const readExisting = () => {
        const query = supabase.from(tableName).select('*');
        if (category !== 'competitor_analysis') return query;
        return competitorId
          ? query.eq('competitor_id', competitorId)
          : query.is('competitor_id', null);
      };
      for (const batch of batches) {
        if (existingRowsError) break;
        const { data, error } = await readExisting().in(keyField, batch);
        if (error) existingRowsError = error;
        else found.push(...(data || []));
      }
      for (const key of singles) {
        if (existingRowsError) break;
        const { data, error } = await readExisting().eq(keyField, key);
        if (error) existingRowsError = error;
        else found.push(...(data || []));
      }
      existingRows = new ExistingRowIndex(keyField, found);
      console.log(
        `🧮 Existing ${tableName}: ${existingRows.size} of ${new Set(keys).size} name(s) found in ` +
        `${batches.length + singles.length} read(s)`,
      );
    }

    if (itemsToWrite.length > 0) {
      // How many rows are handled per inner pass. NOT the request's batchSize -
      // this one used to shadow it, which is how a documented request field
      // came to be ignored (WEB-BE-046).
      const WRITE_CHUNK = 10;
      for (let i = 0; i < itemsToWrite.length; i += WRITE_CHUNK) {
        const batch = itemsToWrite.slice(i, i + WRITE_CHUNK);

        for (const item of batch) {
          try {
            // Transform data based on category
            let transformedData: any = {};
            // Hoisted out of the switch so the post-insert SEO block can read it.
            let knownVenue: KnownVenueData | null = null;

            switch (category) {
              case 'events':
                const parsedEventDateTime = item.date ? parseEventDateTime(item.date) : null;

                // Skip events where we can't parse the date properly
                if (!parsedEventDateTime?.event_start_utc) {
                  console.warn(`⚠️ Skipping event with unparseable date: ${item.title} - ${item.date}`);
                  continue; // Skip this item
                }

                // Check for known venue match to auto-populate address, coordinates, etc.
                const venueText = item.venue || item.location || '';
                knownVenue = await findMatchingKnownVenue(venueText);

                // Build location string from known venue or use AI-extracted data
                let eventLocation = item.location?.substring(0, 100) || "Des Moines, IA";
                let eventVenue = item.venue?.substring(0, 100) || item.location?.substring(0, 100) || "TBD";
                let eventLatitude = null;
                let eventLongitude = null;

                if (knownVenue) {
                  console.log(`🏢 Using known venue data for: ${knownVenue.name}`);

                  // Use canonical venue name
                  eventVenue = knownVenue.name;

                  // Build full address from known venue
                  if (knownVenue.address) {
                    eventLocation = [
                      knownVenue.address,
                      knownVenue.city || 'Des Moines',
                      knownVenue.state || 'IA',
                      knownVenue.zip
                    ].filter(Boolean).join(', ');
                  } else if (knownVenue.city) {
                    eventLocation = `${knownVenue.city}, ${knownVenue.state || 'IA'}`;
                  }
                }

                // The known venue's pair when it has a whole one, else the pair
                // the source published (Catch Des Moines carries geo for venues
                // known_venues has never heard of), else none. Both or neither.
                const coords = ingestCoordinates(knownVenue, item);
                if ('latitude' in coords) {
                  eventLatitude = coords.latitude;
                  eventLongitude = coords.longitude;
                }

                transformedData = {
                  title: item.title?.substring(0, 200) || "Untitled Event",
                  // SEO-057: the model's own labels and footers, not its text.
                  original_description: stripAiLabels(item.description).substring(0, 500),
                  enhanced_description: stripAiLabels(item.description).substring(0, 500),
                  date: parsedEventDateTime.event_start_utc.toISOString(),
                  event_start_local: parsedEventDateTime.event_start_local,
                  event_timezone: parsedEventDateTime.event_timezone,
                  event_start_utc: parsedEventDateTime.event_start_utc,
                  // WEB-BE-038. The adapter knows whether the source announced
                  // a start time; the row is where that has to be recorded,
                  // because by the time anything renders it there is only a
                  // timestamp and no way to tell a placeholder from a showtime.
                  time_tbd: item.time_tbd === true,
                  location: eventLocation,
                  venue: eventVenue,
                  // WEB-BE-049. Every domain adapter's output passes through
                  // here, so this one call covers all twelve of them plus
                  // whatever the model wrote.
                  category: normalizeCategory(item.category),
                  price: item.price?.substring(0, 50) || "See website",
                  // Never a Catch Des Moines listing (WEB-BE-081): linkCatchItems
                  // leaves "" when the page did not say which event it is.
                  source_url: item.source_url || (isCatchListingUrl(url) ? '' : url),
                  is_enhanced: false,
                  updated_at: new Date().toISOString(),
                  // Add coordinates if we have them from known venue
                  ...(eventLatitude !== null && { latitude: eventLatitude }),
                  ...(eventLongitude !== null && { longitude: eventLongitude }),
                };
                break;
                
              case 'restaurants':
                transformedData = {
                  name: rowName(category, item),
                  ...restaurantFacts(item),
                  is_featured: false, // WEB-BE-040: never decided at ingest
                  created_at: new Date().toISOString(),
                  updated_at: new Date().toISOString(),
                };
                break;
                
              case 'playgrounds':
                transformedData = {
                  name: rowName(category, item),
                  location: item.location?.substring(0, 200) || "Des Moines, IA",
                  description: item.description?.substring(0, 500) || "",
                  age_range: item.age_range?.substring(0, 50) || "All ages",
                  amenities: Array.isArray(item.amenities) ? item.amenities.slice(0, 10) : [],
                  rating: item.rating || null,
                  is_featured: false, // WEB-BE-040: never decided at ingest
                  created_at: new Date().toISOString(),
                  updated_at: new Date().toISOString(),
                };
                break;
                
              case 'attractions':
                transformedData = {
                  name: rowName(category, item),
                  type: item.type?.substring(0, 100) || "General",
                  location: item.location?.substring(0, 200) || "Des Moines, IA",
                  description: item.description?.substring(0, 500) || "",
                  rating: item.rating || null,
                  website: item.website?.substring(0, 200) || null,
                  is_featured: false, // WEB-BE-040: never decided at ingest
                  created_at: new Date().toISOString(),
                  updated_at: new Date().toISOString(),
                };
                break;
                
              case 'competitor_analysis':
                transformedData = {
                  // Read once before the loop: the URL is the same for every item.
                  competitor_id: competitorId,
                  title: competitorTitle(item),
                  description: item.description?.substring(0, 1000) || "",
                  url: item.url?.substring(0, 500) || url,
                  content_type: item.content_type?.substring(0, 100) || "General",
                  category: item.category?.substring(0, 100) || "General",
                  content_score: Math.floor(Math.random() * 10) + 1,
                  engagement_metrics: item.engagement_indicators || {},
                  scraped_at: new Date().toISOString(),
                };
                break;
                
              default:
                continue; // Skip unknown categories
            }

            // Check for duplicates
            // Annotated because `let x = []` infers never[], which made every
            // property read off existingItem below a "does not exist on type
            // 'never'" error - six of them were baselined in
            // .github/edge-type-baseline.json as benign noise. They are noise,
            // and one annotation is cheaper than carrying them.
            // deno-lint-ignore no-explicit-any
            let existingItems: any[] = [];
            // THIS READ GATES A WRITE, which is why its error cannot be
            // dropped. All three branches captured `error` and none looked at
            // it, and `data || []` turns a failed lookup into an empty result -
            // indistinguishable from "no duplicate exists". The insert below
            // then runs. A single transient failure here does not lose data,
            // it MANUFACTURES data: a duplicate row for every item in the
            // batch, on a scraper that re-runs on a schedule.
            //
            // Skipping the item is the conservative move. The next scheduled
            // run re-scrapes it, so a skip costs one cycle of latency, while a
            // wrong insert has to be found and cleaned up by hand.
            let dupCheckError: { message?: string } | null = null;
            if (category === 'events' && dedupIndex) {
              const verdict = findIgnoringStatusNotice(dedupIndex, {
                title: transformedData.title,
                date: new Date(transformedData.date),
                venue: transformedData.venue,
                source_url: transformedData.source_url,
              });
              if (verdict.isDuplicate && verdict.existingEvent) {
                existingItems = [verdict.existingEvent];
                const status = statusToWrite(
                  { title: item.title, event_status: item.event_status, source_url: transformedData.source_url },
                  verdict.existingEvent,
                );
                // One day called off inside a longer run says nothing about the run.
                // A notice elsewhere in this batch outranks a plain "scheduled".
                const outranked = status === 'scheduled' && calledOff.has(verdict.existingEvent.id);
                if (status && !outranked && verdict.reason !== 'covered_by_running_event') {
                  calledOff.set(verdict.existingEvent.id, status);
                }
                console.log(`🔁 Duplicate (${verdict.reason}): ${transformedData.title}`);
              }
            } else if (existingRows) {
              const match = existingRows.find(
                category === 'competitor_analysis' ? transformedData.title : transformedData.name,
              );
              existingItems = match ? [match] : [];
              dupCheckError = existingRowsError;
            }

            if (dupCheckError) {
              console.error(
                `[firecrawl-scraper] duplicate check failed for ${tableName}; skipping item rather than risking a duplicate insert:`,
                dupCheckError.message ?? dupCheckError
              );
              continue;
            }

            if (existingItems.length > 0) {
              duplicateCount++;
              const existingItem = existingItems[0];

              // For events: heal a missing image and/or upgrade to a better
              // source_url on the existing row, folded into a single UPDATE.
              // Non-events categories fall through to the plain duplicate log.
              //
              // A match on a row THIS run queued (the page's JSON-LD and the
              // model both reported it) has nothing to heal: it is not in the
              // table yet, and the copy already queued is the one that lands.
              if (category === 'events' && pendingIds.has(existingItem.id)) {
                console.log(`⚠️ Duplicate within this run: ${transformedData.title}`);
              } else if (category === 'events') {
                const updates: Record<string, unknown> = {};

                // Heal a missing image (WEB-AUTO-016): the existing row has no
                // image but this re-scrape carries one. Route it through the same
                // SSRF/dimension-guarded fetchAndStoreImage path as ingest, keyed
                // to the existing row id. Never overwrite a non-empty image_url
                // (respect human-entered / earlier data). Idempotent: once healed
                // the row has an image, so subsequent duplicate hits skip this and
                // fetchAndStoreImage itself no-ops on an already-stored media asset.
                //
                // The heal path takes the venue default too, and here it is a
                // strictly better heal than the fetch: an event at a venue with a
                // default image gets that image with no download at all, where
                // before it got whatever the re-scrape happened to carry.
                const existingHasImage = !!(existingItem.image_url && String(existingItem.image_url).trim());
                if (!existingHasImage) {
                  const healResolved = await resolveEventImage(supabase, {
                    sourceUrl: existingItem.source_url || item.source_url || "",
                    venueText: transformedData.venue,
                    scrapedImageUrl: item.image_url,
                  });
                  if (healResolved.skipFetch && healResolved.imageUrl) {
                    updates.image_url = healResolved.imageUrl;
                  } else if (healResolved.imageUrl && CONTENT_TYPE_MAP[category]) {
                    const healedImageUrl = await fetchAndStoreImage(
                      supabase,
                      healResolved.imageUrl,
                      category,
                      existingItem.id,
                    );
                    if (healedImageUrl) {
                      updates.image_url = healedImageUrl;
                    }
                  }
                }

                // A show is often listed before its tickets are, so the first
                // scrape stores "See website" and every later one landed here
                // and dropped the price it carried (WEB-BE-084).
                const filledPrice = fillMissingPrice(existingItem, transformedData);
                if (filledPrice) updates.price = filledPrice;

                // Upgrade source_url only when the new one is strictly better.
                const oldUrl = existingItem.source_url || '';
                const newUrl = transformedData.source_url || '';
                if (isBetterSourceUrl(oldUrl, newUrl)) updates.source_url = newUrl;

                if (Object.keys(updates).length > 0) {
                  updates.updated_at = new Date().toISOString();
                  const { error: updateError } = await supabase
                    .from(tableName)
                    .update(updates)
                    .eq('id', existingItem.id);

                  if (updateError) {
                    console.error(`❌ Error updating duplicate event:`, updateError);
                    errors.push(updateError);
                  } else {
                    updatedCount++;
                    if (updates.image_url) {
                      console.log(`🖼️ Healed missing image for: ${transformedData.title}`);
                    }
                    if (updates.source_url) {
                      console.log(`🔄 Updated source_url for: ${transformedData.title} (${oldUrl} → ${newUrl})`);
                    }
                  }
                } else {
                  console.log(`⚠️ Duplicate found (no update needed): ${transformedData.title}`);
                }
              } else {
                console.log(`⚠️ Duplicate found: ${transformedData.title || transformedData.name}`);
              }
            } else {
              // Insert new item
              if (category === 'events') {
                transformedData.is_featured = false; // WEB-BE-040: never decided at ingest
                transformedData.created_at = new Date().toISOString();
                // Every event row carries its id, so a chunk never mixes rows
                // with and without one (see flushEventRows).
                transformedData.id = crypto.randomUUID();
              }

              // Persist the image the domain adapter already fetched (seatgeek /
              // catchdesmoines / eventbrite / hyveetix all return item.image_url).
              // Route it through the shared SSRF/dimension-guarded fetchAndStoreImage
              // path (same as ai-crawler) so the remote image is validated and copied
              // into Storage rather than hot-linked blindly. Only touch image_url when
              // the adapter actually provided one — adapters that return image_url:null
              // (barnstormers, milb, sports-schedule) keep the prior behavior. A
              // fetch/validation failure leaves image_url NULL, so the row still inserts.
              // A single-venue source reuses one venue image for every event, so
              // there is nothing to gain from downloading a near-duplicate per
              // event: skipFetch means no egress, no storage object and no
              // media_assets row. An aggregator's event (Catch Des Moines,
              // SeatGeek, Eventbrite) takes the same saving when the venue it
              // names has a default image, and keeps its own artwork otherwise.
              const resolvedImage = await resolveEventImage(supabase, {
                sourceUrl: item.source_url || "",
                venueText: category === 'events' ? transformedData.venue : null,
                scrapedImageUrl: item.image_url,
              });
              if (resolvedImage.skipFetch) {
                transformedData.image_url = resolvedImage.imageUrl;
                console.log(`\u{1F3DB}\uFE0F Venue image for ${resolvedImage.venueName}: skipped per-event fetch`);
              } else if (resolvedImage.imageUrl && CONTENT_TYPE_MAP[category]) {
                // Pre-assign the row id so the stored media_asset is keyed to this record.
                const contentId = transformedData.id ?? crypto.randomUUID();
                transformedData.id = contentId;
                transformedData.image_url = await fetchAndStoreImage(
                  supabase,
                  resolvedImage.imageUrl,
                  category,
                  contentId,
                );
              }

              imageChoices[imageChoice(resolvedImage, transformedData.image_url)]++;

              // Events are queued and written in chunks after the loop, and
              // entered in the index now so a second copy later in this same
              // run collapses onto this one.
              if (category === 'events' && dedupIndex) {
                pendingEventRows.push(transformedData);
                pendingIds.add(transformedData.id);
                const status = statusToWrite(item);
                if (status) calledOff.set(transformedData.id, status);
                dedupIndex.add({
                  id: transformedData.id,
                  title: transformedData.title,
                  date: transformedData.date,
                  venue: transformedData.venue,
                  source_url: transformedData.source_url,
                  image_url: transformedData.image_url ?? null,
                  fingerprint: generateEventFingerprint({
                    title: transformedData.title,
                    date: new Date(transformedData.date),
                    venue: transformedData.venue,
                    source_url: transformedData.source_url,
                  }),
                });
                continue;
              }

              const { error: insertError } = await supabase
                .from(tableName)
                .insert([transformedData]);

              if (insertError) {
                console.error(`❌ Error inserting ${category} item:`, insertError);
                errors.push(insertError);
              } else {
                insertedCount++;
                // The per-item read found this row on a second copy later in
                // the run because it was already in the table; the index has
                // to be told.
                existingRows?.add(transformedData);
                console.log(`✅ Inserted new ${category}: ${transformedData.title || transformedData.name}`);

                // WEB-BE-046. THE SEO CALL THAT USED TO BE HERE NEVER FINISHED.
                // It was invoked without await and without EdgeRuntime.waitUntil
                // - "Run SEO generation asynchronously (don't wait, don't
                // block)" - and the Supabase Edge Runtime kills pending
                // promises when the response is returned. So a Haiku request
                // was started for every inserted event and abandoned mid-flight
                // a few milliseconds later. The .catch() attached to it made it
                // look handled; what it caught was nothing, because the isolate
                // was gone before the fetch resolved.
                //
                // Nothing is lost by removing it: generate-seo-content selects
                // exactly the rows this was for (seo_title IS NULL OR ''), and
                // data-quality-heal runs it nightly. The row gets its SEO
                // fields from a call that is actually awaited.
              }
            }
          } catch (error) {
            console.error(`❌ Error processing ${category} item:`, error);
            errors.push(error);
          }
        }
      }
    }

      if (pendingEventRows.length > 0) {
        const flushed = await flushEventRows(pendingEventRows);
        insertedCount += flushed.inserted;
        // Refused by events_title_venue_date_unique: a row another writer
        // inserted between the read above and this write. A duplicate, not an
        // error - the unique key is doing its job.
        duplicateCount += flushed.conflicts;
        errors.push(...flushed.errors);
        console.log(
          `✅ Inserted ${flushed.inserted} event(s); ${flushed.conflicts} refused by the unique key; ${flushed.errors.length} error(s)`,
        );
      }

      if (calledOff.size > 0) {
        // Not in `errors`: until migration 20261223150010 is applied this is a
        // 42703 on every run, and the events themselves are stored.
        const { written, error } = await writeEventStatuses(supabase, calledOff);
        console.log(`Event status: ${written} of ${calledOff.size} cancelled or postponed event(s) updated`);
        if (error) console.error(`Could not store event_status: ${error}`);
      }

      // Only a clean write earns a fingerprint. Recorded inside the job so a
      // paused run (which never gets here) records nothing either.
      if (errors.length === 0) {
        for (const page of extractedPages) {
          await recordExtraction(supabase, page.previous, page.url, page.hash, page.items, new Date());
        }
      }

      ctx.processed(insertedCount + updatedCount);
      ctx.failed(errors.length);
      ctx.meta({
        url,
        category,
        modelSkipped,
        // How far a paginated adapter read (WEB-BE-051): pages, why the walk
        // stopped, and the latest event day reached against the 90-day horizon.
        ...(adapterResult?.listing ? { listing: adapterResult.listing } : {}),
        ...(adapterResult?.priceReport ? { priceReport: adapterResult.priceReport } : {}),
        // Where each new row's image came from (WEB-BE-084).
        images: imageChoices,
        // An unchanged page is left OUT of `sources`. It inserted nothing
        // because nothing changed, and counting it would start the
        // zero_inserted_streak alert (ingestionHealth.ts) on a healthy source.
        // The daily forced re-extract (REEXTRACT_AFTER_HOURS) keeps a source
        // that really went dark in the counts.
        sources: modelSkipped === 'unchanged' ? {} : {
          [sourceKey]: {
            fetched: allExtractedItems.length,
            // An update is a write. A source whose events all already exist and
            // get refreshed is alive, and counting only inserts would page about it.
            inserted: insertedCount + updatedCount,
            duplicates: duplicateCount,
            errors: errors.length,
          },
        },
      });
    });

    const result = {
      success: true,
      runId: job.runId,
      // The kill switch makes runJob skip the body entirely. scrape-events
      // reads `inserted` from this response, so without this flag a paused
      // scraper would be recorded upstream as a source that produced nothing.
      ...(job.status === "skipped" ? { paused: true } : {}),
      totalFound: allExtractedItems.length,
      // 'jsonld' | 'unchanged' | null - why the model was not called, if it was not.
      modelSkipped,
      futureEvents: batchInfo.totalEvents,
      inserted: insertedCount,
      updated: updatedCount,
      duplicates: duplicateCount,
      errors: errors.length,
      url: url,
      // Batch processing info
      batch: {
        // The size actually applied, not the one that was asked for - they
        // differ when the request omitted batchSize, which is every scheduled
        // call.
        size: effectiveBatchSize,
        processedStart: batchInfo.processedStart,
        processedEnd: batchInfo.processedEnd,
        processedCount: batchInfo.processedEnd - batchInfo.processedStart,
        remainingEvents: batchInfo.remainingEvents,
        visitWebsiteExtracted: batchInfo.visitWebsiteExtracted,
        skippedVisitWebsite: batchInfo.skippedVisitWebsite,
        // Helper for next batch call
        nextSkipEvents: batchInfo.remainingEvents > 0 ? batchInfo.processedEnd : null,
      }
    };

    console.log(`✅ Scrape completed: ${JSON.stringify(result)}`);

    return new Response(JSON.stringify(result), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });

  } catch (error) {
    console.error(`❌ Error in Firecrawl scraper:`, error);
    return new Response(
      JSON.stringify({ 
        error: "Internal server error",
        details: error.message 
      }),
      {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  }
});
/**
 * Write queued event rows in chunks, ON CONFLICT DO NOTHING against
 * (title, venue, event_local_date) - the same statement ingest-events uses.
 *
 * `defaultToNull: false` because a bulk insert's column list is the union of
 * every row's keys, and a key one row lacks would otherwise be written as NULL
 * over the column default. A chunk that fails as a whole is retried row by row,
 * so one bad row costs itself and not the forty-nine beside it.
 */
async function flushEventRows(
  rows: Record<string, unknown>[],
): Promise<{ inserted: number; conflicts: number; errors: unknown[] }> {
  let inserted = 0;
  let conflicts = 0;
  const errors: unknown[] = [];

  const write = async (chunk: Record<string, unknown>[]) =>
    await supabase
      .from('events')
      .upsert(chunk, {
        onConflict: 'title,venue,event_local_date',
        ignoreDuplicates: true,
        defaultToNull: false,
      })
      .select('id');

  for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
    const chunk = rows.slice(i, i + INSERT_CHUNK);
    const { data, error } = await write(chunk);
    if (!error) {
      inserted += (data || []).length;
      conflicts += chunk.length - (data || []).length;
      continue;
    }
    console.error(`❌ Chunk insert failed (${error.message}); retrying ${chunk.length} row(s) one at a time`);
    for (const row of chunk) {
      const single = await write([row]);
      if (single.error) {
        console.error(`❌ Error inserting event "${row.title}":`, single.error);
        errors.push(single.error);
      } else if ((single.data || []).length === 1) {
        inserted++;
      } else {
        conflicts++;
      }
    }
  }
  return { inserted, conflicts, errors };
}

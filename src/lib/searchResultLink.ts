import type { SearchResult } from "@/hooks/useAdvancedSearch";
import { createEventSlugWithCentralTime } from "@/lib/timezone";
import { contentSlug } from "@/lib/slugHref";

/**
 * Where an advanced-search result links (WEB-PERF-031).
 *
 * Each type links the way its own detail route resolves. Attractions and
 * playgrounds resolve by the stored slug column, never by id
 * (src/lib/resolveBySlug.ts), so an id link opened Not Found. The stored slug
 * wins over createSlug(title): the backfill suffixed duplicate names, so a
 * link rebuilt from the second "Riverview Park" opened the first one. With
 * neither a slug nor a title the link goes to the list page rather than an id.
 */
export function searchResultLink(result: SearchResult): string {
  switch (result.type) {
    case "event":
      // A row with no date falls back to the id, which useEventBySlug resolves.
      return result.event_start_utc || result.date
        ? `/events/${createEventSlugWithCentralTime(result.title, result)}`
        : `/events/${encodeURIComponent(result.id)}`;
    case "restaurant":
      return `/restaurants/${result.slug || result.id}`;
    case "attraction": {
      const slug = contentSlug({ slug: result.slug, name: result.title });
      return slug ? `/attractions/${slug}` : "/attractions";
    }
    case "playground": {
      const slug = contentSlug({ slug: result.slug, name: result.title });
      return slug ? `/playgrounds/${slug}` : "/playgrounds";
    }
  }
}

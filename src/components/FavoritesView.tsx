import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Heart, Loader2, Trash2, UtensilsCrossed, Landmark, Play, Hotel as HotelIcon, BookOpen } from "lucide-react";
import { useFavorites } from "@/hooks/useFavorites";
import { Badge } from "@/components/ui/badge";
import { attractionHref, playgroundHref } from "@/lib/slugHref";
import { createEventSlugWithCentralTime, formatEventPart } from "@/lib/timezone";
import { eventOutboundLink } from "@/lib/eventSchema";
import { logOutboundClick } from "@/lib/outboundClicks";
import { useFavoritedRows } from "@/hooks/useFavoritedRows";
import {
  EVENT_LIST_LINK_COLUMNS,
  RESTAURANT_LIST_COLUMNS,
  ATTRACTION_LIST_COLUMNS,
  PLAYGROUND_LIST_COLUMNS,
  HOTEL_LIST_COLUMNS,
  ARTICLE_LIST_COLUMNS,
} from "@/lib/listColumns";
import { createLogger } from '@/lib/logger';
import { SpriteIcon } from "@/components/ui/SpriteIcon";

const log = createLogger('FavoritesView');

/**
 * The icon link to an event's own page. eventOutboundLink takes http(s) only:
 * source_url can be a submitter's website_url (copied by publish_submission).
 */
export function EventSourceLink({ event }: { event: Parameters<typeof eventOutboundLink>[0] & { id: string; title: string } }) {
  const outbound = eventOutboundLink(event);
  if (!outbound) return null;
  return (
    <div className="flex items-center gap-2">
      <Button asChild size="sm" variant="outline">
        <a
          href={outbound.href}
          target="_blank"
          rel={outbound.rel}
          aria-label={`${event.title} source website (opens in a new tab)`}
          onClick={() =>
            logOutboundClick({
              kind: outbound.sellsTickets ? "ticket" : "event_listing",
              contentType: "event",
              contentId: event.id,
              href: outbound.href,
              tagged: outbound.sponsored,
            })
          }
        >
          <SpriteIcon name="external-link" className="h-4 w-4" aria-hidden="true" />
        </a>
      </Button>
      {outbound.sponsored && <span className="text-[11px] text-muted-foreground">Affiliate link</span>}
    </div>
  );
}

export function FavoritesView() {
  const { user } = useAuth();
  const { favoritedEvents, toggleFavorite } = useFavorites();

  // Fetch full event details for favorited events
  const { data: events, isLoading: eventsLoading } = useQuery({
    queryKey: ["favorited-events-details", user?.id, favoritedEvents],
    queryFn: async () => {
      if (!favoritedEvents || favoritedEvents.length === 0) return [];

      const { data, error } = await supabase
        .from("events")
        .select(EVENT_LIST_LINK_COLUMNS)
        .in("id", favoritedEvents)
        .order("date", { ascending: true });

      if (error) throw error;
      return data;
    },
    enabled: favoritedEvents.length > 0,
  });

  // Fetch favorited restaurants.
  //
  // Reads `content_favorites`, which is where useContentFavorites (the hook
  // behind every non-event FavoriteButton) actually writes. This previously read
  // `user_restaurant_interactions`, which nothing writes to, so saved
  // restaurants never appeared here (WEB-QA-010).
  const { data: favoritedRestaurants, isLoading: restaurantsLoading } =
    useFavoritedRows<Record<string, unknown>>("restaurant", "restaurants", RESTAURANT_LIST_COLUMNS);

  // Fetch favorited attractions. Same source as restaurants above — the write
  // path is useContentFavorites -> content_favorites (WEB-QA-010). This
  // previously read `user_attraction_interactions`, which does not exist in the
  // schema at all, so the query always errored and the block always returned [].
  const { data: favoritedAttractions, isLoading: attractionsLoading } =
    useFavoritedRows<Record<string, unknown>>("attraction", "attractions", ATTRACTION_LIST_COLUMNS);

  // Fetch favorited playgrounds.
  //
  // PlaygroundDetails has shipped a working FavoriteButton (contentType
  // "playground") for as long as the restaurant and attraction ones, but this
  // view only ever queried "restaurant" and "attraction" - so a saved playground
  // was written to content_favorites, confirmed with a toast, and shown as a
  // filled heart on the playground page, while never appearing in Favorites at
  // all. If a playground was a user's ONLY favorite, totalFavorites summed to
  // zero and this view rendered "No Favorites Yet" over a row that existed.
  //
  // The five acceptance criteria on WEB-UX-010 all pass without this: they cover
  // the save control and the filled heart on return, and never say the item has
  // to appear in the favorites list. The unused `Play` icon imported at the top
  // of this file is what is left of the tab that was meant to go with it.
  const { data: favoritedPlaygrounds, isLoading: playgroundsLoading } =
    useFavoritedRows<Record<string, unknown>>("playground", "playgrounds", PLAYGROUND_LIST_COLUMNS);

  // Fetch favorited hotels. Until WEB-UX-010's second pass there was no way to
  // create one of these rows: "hotel" was a declared content type in
  // useContentFavorites and lib/guestFavorites, but no page rendered a
  // FavoriteButton for it, so the type was unreachable from both ends. The save
  // control now lives on HotelDetails and this is the list half of it.
  //
  // `hotels` is the one content table here with a real `slug` column, so the
  // link below does not need lib/slug the way the playground one does.
  const { data: favoritedHotels, isLoading: hotelsLoading } =
    useFavoritedRows<Record<string, unknown>>("hotel", "hotels", HOTEL_LIST_COLUMNS);

  // Fetch saved guides (XPLAT-013 AC8). iOS and the web article page both
  // write content_favorites with content_type 'article', but this screen never
  // read that type, so a guide saved on the phone showed as a filled Save on
  // its web page and in no web list. RLS on articles serves published rows
  // only, so a guide that was unpublished after saving drops out of the list.
  const { data: favoritedArticles, isLoading: articlesLoading } =
    useFavoritedRows<Record<string, unknown>>("article", "articles", ARTICLE_LIST_COLUMNS);

  const isLoading =
    eventsLoading || restaurantsLoading || attractionsLoading || playgroundsLoading || hotelsLoading || articlesLoading;

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
        <span className="ml-2 text-muted-foreground">Loading your favorites...</span>
      </div>
    );
  }

  const totalFavorites =
    (events?.length || 0) +
    (favoritedRestaurants?.length || 0) +
    (favoritedAttractions?.length || 0) +
    (favoritedPlaygrounds?.length || 0) +
    (favoritedHotels?.length || 0) +
    (favoritedArticles?.length || 0);

  if (totalFavorites === 0) {
    return (
      <div className="text-center py-12">
        <Heart className="h-16 w-16 text-muted-foreground mx-auto mb-4" />
        <h3 className="text-xl font-semibold mb-2">No Favorites Yet</h3>
        <p className="text-muted-foreground mb-6">
          Start exploring and save your favorite events, restaurants, attractions, playgrounds and guides!
        </p>
        <div className="flex gap-3 justify-center">
          <Button asChild>
            <a href="/events">
              <SpriteIcon name="calendar" className="h-4 w-4 mr-2" />
              Browse Events
            </a>
          </Button>
          <Button asChild variant="outline">
            <a href="/restaurants">
              <UtensilsCrossed className="h-4 w-4 mr-2" />
              Browse Restaurants
            </a>
          </Button>
        </div>
      </div>
    );
  }

  return (
    <Tabs defaultValue="events" className="w-full">
      <TabsList className="grid w-full grid-cols-6">
        <TabsTrigger value="events" className="flex items-center gap-2">
          <SpriteIcon name="calendar" className="h-4 w-4" />
          Events ({events?.length || 0})
        </TabsTrigger>
        <TabsTrigger value="restaurants" className="flex items-center gap-2">
          <UtensilsCrossed className="h-4 w-4" />
          Restaurants ({favoritedRestaurants?.length || 0})
        </TabsTrigger>
        <TabsTrigger value="attractions" className="flex items-center gap-2">
          <Landmark className="h-4 w-4" />
          Attractions ({favoritedAttractions?.length || 0})
        </TabsTrigger>
        <TabsTrigger value="playgrounds" className="flex items-center gap-2">
          <Play className="h-4 w-4" />
          Playgrounds ({favoritedPlaygrounds?.length || 0})
        </TabsTrigger>
        <TabsTrigger value="hotels" className="flex items-center gap-2">
          <HotelIcon className="h-4 w-4" />
          Hotels ({favoritedHotels?.length || 0})
        </TabsTrigger>
        <TabsTrigger value="guides" className="flex items-center gap-2">
          <BookOpen className="h-4 w-4" />
          Guides ({favoritedArticles?.length || 0})
        </TabsTrigger>
      </TabsList>

      {/* Events Tab */}
      <TabsContent value="events" className="space-y-4 mt-6">
        {events && events.length > 0 ? (
          <div className="grid gap-4 md:grid-cols-2">
            {events.map((event: any) => (
              <Card key={event.id} className="hover:shadow-md transition-shadow">
                <CardContent className="p-6">
                  <div className="flex items-start justify-between mb-3">
                    <div className="flex-1">
                      <h3 className="font-semibold text-lg mb-1 line-clamp-2">
                        {event.title}
                      </h3>
                      {event.category && (
                        <Badge variant="secondary" className="mb-2">
                          {event.category}
                        </Badge>
                      )}
                    </div>
                    <Button
                      variant="ghost"
                      size="icon"
                      onClick={() => toggleFavorite(event.id)}
                      className="flex-shrink-0"
                      aria-label="Remove from favorites"
                    >
                      <Heart className="h-5 w-5 fill-red-500 text-red-500" />
                    </Button>
                  </div>

                  {formatEventPart(event, "MMM d, yyyy") && (
                    <div className="flex items-center gap-2 text-sm text-muted-foreground mb-2">
                      <SpriteIcon name="calendar" className="h-4 w-4" />
                      {/* Central, not the reader's zone: an 11:30 PM show is
                          the next UTC day (WEB-QA-029). */}
                      <span>{formatEventPart(event, "MMM d, yyyy")}</span>
                      {/* No `at {time}` span here: public.events has no `time`
                          column, so it had never rendered. The times live in
                          event_start_local / event_start_utc, and rendering one
                          is a Central-timezone question (WEB-QA-029) rather
                          than a string to print. WEB-PERF-034. */}
                    </div>
                  )}

                  {event.venue && (
                    <div className="flex items-center gap-2 text-sm text-muted-foreground mb-4">
                      <SpriteIcon name="map-pin" className="h-4 w-4" />
                      <span className="line-clamp-1">{event.venue}</span>
                    </div>
                  )}

                  <div className="flex gap-2">
                    <Button asChild size="sm" className="flex-1">
                      {/* Events have no slug column; the slug is derived
                          from title + Central date, which EVENT_LIST_COLUMNS
                          carries. An undated row keeps the id, which
                          useEventBySlug resolves (events plan WP9). */}
                      <a
                        href={`/events/${
                          event.event_start_utc || event.date
                            ? createEventSlugWithCentralTime(event.title, event)
                            : encodeURIComponent(event.id)
                        }`}
                      >
                        View Details
                      </a>
                    </Button>
                    <EventSourceLink event={event} />
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        ) : (
          <div className="text-center py-8">
            <SpriteIcon name="calendar" className="h-12 w-12 text-muted-foreground mx-auto mb-3" />
            <p className="text-muted-foreground">No favorite events yet</p>
          </div>
        )}
      </TabsContent>

      {/* Restaurants Tab */}
      <TabsContent value="restaurants" className="space-y-4 mt-6">
        {favoritedRestaurants && favoritedRestaurants.length > 0 ? (
          <div className="grid gap-4 md:grid-cols-2">
            {favoritedRestaurants.map((restaurant: any) => (
              <Card key={restaurant.id} className="hover:shadow-md transition-shadow">
                <CardContent className="p-6">
                  <div className="flex items-start justify-between mb-3">
                    <div className="flex-1">
                      <h3 className="font-semibold text-lg mb-1 line-clamp-2">
                        {restaurant.name}
                      </h3>
                      {restaurant.cuisine && (
                        <Badge variant="secondary" className="mb-2">
                          {restaurant.cuisine}
                        </Badge>
                      )}
                    </div>
                  </div>

                  {/* `location`, not `address`: public.restaurants has no
                      address column, so this line had never rendered. It was
                      invisible under select('*') - the field came back
                      undefined and the && swallowed it. WEB-PERF-034. */}
                  {restaurant.location && (
                    <div className="flex items-center gap-2 text-sm text-muted-foreground mb-4">
                      <SpriteIcon name="map-pin" className="h-4 w-4" />
                      <span className="line-clamp-1">{restaurant.location}</span>
                    </div>
                  )}

                  {restaurant.description && (
                    <p className="text-sm text-muted-foreground mb-4 line-clamp-2">
                      {restaurant.description}
                    </p>
                  )}

                  <Button asChild size="sm" className="w-full">
                    <a href={`/restaurants/${restaurant.slug || restaurant.id}`}>
                      View Details
                    </a>
                  </Button>
                </CardContent>
              </Card>
            ))}
          </div>
        ) : (
          <div className="text-center py-8">
            <UtensilsCrossed className="h-12 w-12 text-muted-foreground mx-auto mb-3" />
            <p className="text-muted-foreground">No favorite restaurants yet</p>
          </div>
        )}
      </TabsContent>

      {/* Attractions Tab */}
      <TabsContent value="attractions" className="space-y-4 mt-6">
        {favoritedAttractions && favoritedAttractions.length > 0 ? (
          <div className="grid gap-4 md:grid-cols-2">
            {favoritedAttractions.map((attraction: any) => (
              <Card key={attraction.id} className="hover:shadow-md transition-shadow">
                <CardContent className="p-6">
                  <div className="flex items-start justify-between mb-3">
                    <div className="flex-1">
                      <h3 className="font-semibold text-lg mb-1 line-clamp-2">
                        {attraction.name}
                      </h3>
                      {/* `type`, not `category`, for the same reason: no
                          category column on public.attractions, so this badge
                          had never rendered either. */}
                      {attraction.type && (
                        <Badge variant="secondary" className="mb-2">
                          {attraction.type}
                        </Badge>
                      )}
                    </div>
                  </div>

                  {attraction.address && (
                    <div className="flex items-center gap-2 text-sm text-muted-foreground mb-4">
                      <SpriteIcon name="map-pin" className="h-4 w-4" />
                      <span className="line-clamp-1">{attraction.address}</span>
                    </div>
                  )}

                  {attraction.description && (
                    <p className="text-sm text-muted-foreground mb-4 line-clamp-2">
                      {attraction.description}
                    </p>
                  )}

                  <Button asChild size="sm" className="w-full">
                    {/* The stored slug (WEB-PERF-031). This linked by id,
                        but AttractionDetails resolves only by the slug column,
                        so /attractions/<uuid> was a Not Found page.
                        ATTRACTION_LIST_COLUMNS selects slug. */}
                    <a href={attractionHref(attraction)}>
                      View Details
                    </a>
                  </Button>
                </CardContent>
              </Card>
            ))}
          </div>
        ) : (
          <div className="text-center py-8">
            <Landmark className="h-12 w-12 text-muted-foreground mx-auto mb-3" />
            <p className="text-muted-foreground">No favorite attractions yet</p>
          </div>
        )}
      </TabsContent>

      {/* Playgrounds Tab */}
      <TabsContent value="playgrounds" className="space-y-4 mt-6">
        {favoritedPlaygrounds && favoritedPlaygrounds.length > 0 ? (
          <div className="grid gap-4 md:grid-cols-2">
            {favoritedPlaygrounds.map((playground: any) => (
              <Card key={playground.id} className="hover:shadow-md transition-shadow">
                <CardContent className="p-6">
                  <div className="flex items-start justify-between mb-3">
                    <div className="flex-1">
                      <h3 className="font-semibold text-lg mb-1 line-clamp-2">
                        {playground.name}
                      </h3>
                      {playground.age_range && (
                        <Badge variant="secondary" className="mb-2">
                          Ages {playground.age_range}
                        </Badge>
                      )}
                    </div>
                  </div>

                  {playground.location && (
                    <div className="flex items-center gap-2 text-sm text-muted-foreground mb-4">
                      <SpriteIcon name="map-pin" className="h-4 w-4" />
                      <span className="line-clamp-1">{playground.location}</span>
                    </div>
                  )}

                  {playground.description && (
                    <p className="text-sm text-muted-foreground mb-4 line-clamp-2">
                      {playground.description}
                    </p>
                  )}

                  <Button asChild size="sm" className="w-full">
                    <a href={playgroundHref(playground)}>
                      View Details
                    </a>
                  </Button>
                </CardContent>
              </Card>
            ))}
          </div>
        ) : (
          <div className="text-center py-8">
            <Play className="h-12 w-12 text-muted-foreground mx-auto mb-3" />
            <p className="text-muted-foreground">No favorite playgrounds yet</p>
          </div>
        )}
      </TabsContent>

      {/* Hotels Tab */}
      <TabsContent value="hotels" className="space-y-4 mt-6">
        {favoritedHotels && favoritedHotels.length > 0 ? (
          <div className="grid gap-4 md:grid-cols-2">
            {favoritedHotels.map((hotel: any) => (
              <Card key={hotel.id} className="hover:shadow-md transition-shadow">
                <CardContent className="p-6">
                  <div className="flex items-start justify-between mb-3">
                    <div className="flex-1">
                      <h3 className="font-semibold text-lg mb-1 line-clamp-2">
                        {hotel.name}
                      </h3>
                      {hotel.hotel_type && (
                        <Badge variant="secondary" className="mb-2">
                          {hotel.hotel_type}
                        </Badge>
                      )}
                    </div>
                  </div>

                  {hotel.address && (
                    <div className="flex items-center gap-2 text-sm text-muted-foreground mb-4">
                      <SpriteIcon name="map-pin" className="h-4 w-4" />
                      <span className="line-clamp-1">{hotel.address}</span>
                    </div>
                  )}

                  {hotel.short_description && (
                    <p className="text-sm text-muted-foreground mb-4 line-clamp-2">
                      {hotel.short_description}
                    </p>
                  )}

                  <Button asChild size="sm" className="w-full">
                    <a href={`/stay/${hotel.slug || hotel.id}`}>
                      View Details
                    </a>
                  </Button>
                </CardContent>
              </Card>
            ))}
          </div>
        ) : (
          <div className="text-center py-8">
            <HotelIcon className="h-12 w-12 text-muted-foreground mx-auto mb-3" />
            <p className="text-muted-foreground">No favorite hotels yet</p>
          </div>
        )}
      </TabsContent>

      {/* Guides Tab */}
      <TabsContent value="guides" className="space-y-4 mt-6">
        {favoritedArticles && favoritedArticles.length > 0 ? (
          <div className="grid gap-4 md:grid-cols-2">
            {favoritedArticles.map((article: Record<string, unknown>) => (
              <Card key={String(article.id)} className="hover:shadow-md transition-shadow">
                <CardContent className="p-6">
                  <div className="flex items-start justify-between mb-3">
                    <div className="flex-1">
                      <h3 className="font-semibold text-lg mb-1 line-clamp-2">
                        {String(article.title ?? "")}
                      </h3>
                      {typeof article.category === "string" && article.category && (
                        <Badge variant="secondary" className="mb-2">
                          {article.category}
                        </Badge>
                      )}
                    </div>
                  </div>

                  {typeof article.excerpt === "string" && article.excerpt && (
                    <p className="text-sm text-muted-foreground mb-4 line-clamp-2">
                      {article.excerpt}
                    </p>
                  )}

                  <Button asChild size="sm" className="w-full">
                    {/* The stored slug: articles.slug is NOT NULL and is the
                        only key /articles/:slug resolves. */}
                    <a href={`/articles/${encodeURIComponent(String(article.slug ?? ""))}`}>
                      Read Guide
                    </a>
                  </Button>
                </CardContent>
              </Card>
            ))}
          </div>
        ) : (
          <div className="text-center py-8">
            <BookOpen className="h-12 w-12 text-muted-foreground mx-auto mb-3" />
            <p className="text-muted-foreground">No saved guides yet</p>
          </div>
        )}
      </TabsContent>
    </Tabs>
  );
}

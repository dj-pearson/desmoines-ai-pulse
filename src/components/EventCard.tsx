/**
 * EventCard — the denser/legacy event card.
 *
 * Primary event LIST pages standardized on SocialEventCard (WEB-UX-009) for a
 * consistent layout that always shows the event time. EventCard is retained
 * deliberately for denser, secondary contexts — the related-events rail on
 * EventDetails, featured/nearby rails, dashboards, and profile lists — where
 * the social-preview chrome of SocialEventCard would be too heavy. Do not use
 * it for the main browse/list grids.
 */
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { AIDisclosureBadge } from "@/components/AIDisclosureBadge";
import EventFeedback from "@/components/EventFeedback";
import ShareDialog from "@/components/ShareDialog";
import { FavoriteButton } from "@/components/FavoriteButton";
import { SocialProofBadge } from "@/components/SocialProofBadge";
import { useTrackInteraction } from "@/hooks/useFeedback";
import { useAuth } from "@/hooks/useAuth";
import { useViewTracking } from "@/hooks/useViewTracking";
import { useEventStatus } from "@/hooks/useEventStatuses";
import { eventStatusLabel } from "@/lib/eventStatus";
import { recordView } from "@/lib/recentlyViewed";
import { markdownToPlainText } from "@/lib/aiText";
import { Event } from "@/lib/types";
import {
  createEventSlugWithCentralTime,
  formatEventDateShort,
} from "@/lib/timezone";
import { DollarSign, ImageOff } from "lucide-react";
import { Link } from "react-router-dom";
import { useState, useEffect, memo, useCallback, useRef } from "react";
import { OptimizedImage } from "@/components/OptimizedImage";
import { SponsoredBadge } from "@/components/SponsoredBadge";
import { isSponsoredActive, logSponsoredClick } from "@/lib/sponsored";
import { useSponsoredImpression } from "@/hooks/useSponsoredImpression";
import { getEventCategoryBadgeClass, STATUS_BADGE } from "@/lib/categoryStyles";
import { SpriteIcon } from "@/components/ui/SpriteIcon";

const createSlug = (name: string): string => {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
};

interface EventCardProps {
  event: Event;
  onViewDetails: (event: Event) => void;
  /**
   * True for the cards above the fold on first paint, which loads the image
   * eagerly at high fetch priority instead of lazily.
   *
   * WEB-PERF-040. OptimizedImage has always supported this and NO caller in
   * the app passed it, so every image on the site - the LCP element on the
   * hubs included - was loading="lazy" with no priority hint.
   */
  priority?: boolean;
}

function EventCardComponent({ event, onViewDetails, priority = false }: EventCardProps) {
  const { isAuthenticated } = useAuth();
  const trackInteraction = useTrackInteraction();
  const calledOff = eventStatusLabel(useEventStatus(event));
  const { trackView } = useViewTracking(event.id);
  const [isNew, setIsNew] = useState(false);
  const [imageError, setImageError] = useState(false);

  // Check if event is new (created within last 7 days)
  useEffect(() => {
    if (event.created_at) {
      const createdDate = new Date(event.created_at);
      const daysSinceCreated = (Date.now() - createdDate.getTime()) / (1000 * 60 * 60 * 24);
      setIsNew(daysSinceCreated <= 7);
    }
  }, [event.created_at]);

  // EXPIRY IS PART OF BEING SPONSORED. This card read `event.is_sponsored`
  // directly in three places, so an event whose sponsored_until had already
  // passed kept the amber ring and the "Sponsored" label until somebody flipped
  // the boolean by hand. RestaurantCard has always gone through this helper
  // (RestaurantCard.tsx:105); EventCard was the one display path that did not.
  // isSponsoredActive treats a null sponsored_until as open-ended, so rows
  // without an end date behave exactly as before. (WEB-FEAT-005)
  const sponsoredActive = isSponsoredActive(event);

  // Sponsored telemetry, matching RestaurantCard (:107, :116). EventCard had the
  // boost and the badge and reported NOTHING - an advertiser buying an event
  // listing got no impression or click record while a restaurant listing did.
  const cardRef = useRef<HTMLDivElement>(null);
  useSponsoredImpression(cardRef, "event", event.id, sponsoredActive);

  const handleViewDetails = useCallback(() => {
    if (sponsoredActive) logSponsoredClick("event", event.id);

    // Track interaction
    if (isAuthenticated) {
      trackInteraction(event.id, "view");
    }

    // Opening the quick view counts as a view. It goes into the one unified
    // store the home rail reads (WEB-FEAT-007); this card used to write the
    // legacy `desmoines_recently_viewed` key, which nothing on Home showed.
    recordView({
      id: event.id,
      type: "event",
      title: event.title,
      href: `/events/${createEventSlugWithCentralTime(event.title, event)}`,
      image_url: event.image_url ?? undefined,
      subtitle: event.venue || event.location || event.category || undefined,
    });

    // Track view in analytics
    trackView();

    onViewDetails(event);
  }, [isAuthenticated, trackInteraction, event, trackView, onViewDetails, sponsoredActive]);



  return (
    <Card ref={cardRef} className={`overflow-hidden hover:shadow-lg transition-all duration-200 hover:scale-[1.02] card-interactive group focus-within:ring-2 focus-within:ring-primary focus-within:ring-offset-2 ${sponsoredActive ? 'ring-2 ring-amber-400/60' : ''}`}>
      {/* Image with overlay badges */}
      <div className="relative overflow-hidden">
        {event.image_url && !imageError ? (
          <OptimizedImage
            src={event.image_url}
            alt={event.title}
            width={640}
            height={192}
            className="transition-transform duration-200 group-hover:scale-105 object-cover"
            containerClassName="w-full h-48"
            aspectRatio="640/192"
            sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 33vw"
            priority={priority}
            onError={() => setImageError(true)}
          />
        ) : (
          <div className="w-full h-48 bg-gradient-to-br from-muted to-muted/50 flex flex-col items-center justify-center gap-2" role="img" aria-label={`No image available for ${event.title}`}>
            <ImageOff className="h-10 w-10 text-muted-foreground/50" aria-hidden="true" />
            <span className="text-xs text-muted-foreground/70">No image available</span>
          </div>
        )}

        {/* Overlay badges for urgency/social proof */}
        <div className="absolute top-2 left-2 right-2 flex items-start justify-between gap-2">
          <div className="flex flex-col gap-2">
            {sponsoredActive && <SponsoredBadge />}
            {!sponsoredActive && isNew && <SocialProofBadge type="new" size="sm" />}
          </div>

          {/* Distance Badge (only shown in Near Me mode) */}
          {(event as any).distance_meters && (
            <Badge variant="secondary" className="text-xs bg-primary text-primary-foreground shadow-lg">
              <SpriteIcon name="map-pin" className="h-3 w-3 mr-1" />
              {((event as any).distance_meters * 0.000621371).toFixed(1)} mi
            </Badge>
          )}
        </div>
      </div>

      <CardHeader className="pb-2">
        <div className="flex items-center justify-between mb-2 flex-wrap gap-2">
          <Badge className={getEventCategoryBadgeClass(event.category)}>
            {event.category}
          </Badge>
          <div className="flex items-center gap-2">
            {calledOff && <Badge className={`${STATUS_BADGE.calledOff} border-0`}>{calledOff}</Badge>}
            {event.is_enhanced && (
              <AIDisclosureBadge
                label="AI-enhanced"
                tooltip="The description for this event was rewritten or expanded with AI assistance. Original event details come from the venue or promoter. Please verify times, prices, and availability directly with the source."
              />
            )}
          </div>
        </div>
        <CardTitle className="text-lg line-clamp-2">{event.title}</CardTitle>
      </CardHeader>

      <CardContent className="space-y-3">
        <CardDescription className="line-clamp-3">
          {markdownToPlainText(event.enhanced_description || event.original_description)}
        </CardDescription>

        <div className="space-y-2 text-sm text-neutral-600 dark:text-neutral-400">
          <div className="flex items-center">
            <SpriteIcon name="calendar" className="h-4 w-4 mr-2" aria-hidden="true" />
            <span>{formatEventDateShort(event)}</span>
          </div>

          <div className="flex items-center">
            <SpriteIcon name="map-pin" className="h-4 w-4 mr-2" aria-hidden="true" />
            <span>{event.venue || event.location}</span>
          </div>

          {event.price && (
            <div className="flex items-center">
              <DollarSign className="h-4 w-4 mr-2" aria-hidden="true" />
              <span>{event.price}</span>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between pt-2">
          <div className="flex gap-2 flex-wrap">
            <Button
              onClick={handleViewDetails}
              className="bg-primary hover:bg-primary/90 text-primary-foreground"
            >
              View Details
            </Button>

            <Button asChild variant="outline" size="sm">
              <Link
                to={`/events/${createEventSlugWithCentralTime(
                  event.title,
                  event
                )}`}
                aria-label={`View full page for ${event.title}`}
              >
                <SpriteIcon name="external-link" className="h-4 w-4 mr-1" aria-hidden="true" />
                Full Page
              </Link>
            </Button>

            <FavoriteButton eventId={event.id} itemName={event.title} variant="ghost" size="icon" />

            <ShareDialog
              title={event.title}
              itemName={event.title}
              itemId={event.id}
              shareTarget={{ type: "event", id: event.id }}
              description={markdownToPlainText(event.enhanced_description || event.original_description) || `Join us for ${event.title}`}
              url={`${window.location.origin}/events/${createEventSlugWithCentralTime(event.title, event)}`}
            />
          </div>

          {isAuthenticated && (
            <EventFeedback eventId={event.id} itemName={event.title} className="ml-2" />
          )}
        </div>
      </CardContent>
    </Card>
  );
}

// Memoize to prevent unnecessary re-renders when parent updates
const EventCard = memo(EventCardComponent);
export default EventCard;

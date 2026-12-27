import { useId, useState } from "react";
import { CalendarFeedLinks } from "@/components/events/CalendarFeedLinks";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { linksForFeedUrl } from "@/lib/calendarFeeds";
import { findRestaurantArea, RESTAURANT_AREAS } from "@/lib/restaurantAreas";
import { ledgerFeedName, ledgerFeedUrl } from "@/lib/restaurantLedgerFeeds";

/**
 * Follow openings and closings, for the metro or one area, in a calendar or a
 * feed reader. No account: the subscription lives in the reader's own app.
 */
export function FollowLedgerDialog({ areaSlug }: { /** The page's area, preselected. "" for the metro. */ areaSlug: string }) {
  const id = useId();
  const [slug, setSlug] = useState(areaSlug);
  const area = findRestaurantArea(slug);
  const links = linksForFeedUrl(ledgerFeedUrl("ics", area?.slug), ledgerFeedName(area));

  return (
    <Dialog
      onOpenChange={(open) => {
        if (open) setSlug(areaSlug);
      }}
    >
      <DialogTrigger asChild>
        <Button type="button" variant="outline" className="min-h-11">
          Follow
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Follow openings and closings</DialogTitle>
          <DialogDescription>
            Each one appears in your calendar on its date, and your calendar app checks for new ones on its own.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-1">
          <label htmlFor={`${id}-area`} className="text-sm font-medium">
            Area
          </label>
          <select
            id={`${id}-area`}
            className="h-11 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            value={slug}
            onChange={(e) => setSlug(e.target.value)}
          >
            <option value="">Anywhere in the metro</option>
            {RESTAURANT_AREAS.map((a) => (
              <option key={a.slug} value={a.slug}>
                {a.label}
              </option>
            ))}
          </select>
        </div>

        <CalendarFeedLinks links={links} inputId={`${id}-url`} />

        <p className="text-sm text-muted-foreground">
          Use a feed reader?{" "}
          <a
            href={ledgerFeedUrl("xml", area?.slug)}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-11 items-center font-medium text-primary underline underline-offset-4"
          >
            Open the RSS feed
          </a>
        </p>
      </DialogContent>
    </Dialog>
  );
}

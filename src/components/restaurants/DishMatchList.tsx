import { Link } from "react-router-dom";
import { dishMenuDate, dishMenuHref, dishPriceText, type DishMatch } from "@/hooks/useDishSearch";

/**
 * One row per place: the dish, its price when the menu is recent enough to
 * quote, the place, whether it is open, and when the menu was captured. The
 * whole row is the link to that menu.
 */
export function DishMatchList({
  items,
}: {
  items: ReadonlyArray<{ match: DishMatch; /** "Open until 9 PM", or null when the hours can't be read. */ statusLine: string | null }>;
}) {
  return (
    <ul className="divide-y divide-border overflow-hidden rounded-xl border bg-card">
      {items.map(({ match, statusLine }) => {
        const price = dishPriceText(match.price);
        const date = dishMenuDate(match.captured_at);
        const more = match.match_count - 1;
        return (
          <li key={match.restaurant_id}>
            <Link
              to={dishMenuHref(match.restaurant)}
              className="block min-h-11 px-4 py-3 text-foreground transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <span className="font-medium">{match.item_name}</span>
              {price && <> <span className="tabular-nums">{price}</span></>}
              {more > 0 && ` and ${more} more`} at{" "}
              <span className="font-semibold text-primary">{match.restaurant.name}</span>
              {(statusLine || date) && (
                <span className="block text-sm text-muted-foreground">
                  {[statusLine, date].filter(Boolean).join(" \u00b7 ")}
                </span>
              )}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

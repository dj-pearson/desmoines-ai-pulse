import { Link } from "react-router-dom";
import { ledgerLine, ledgerPath, ledgerSourceName, type LedgerEntry } from "@/lib/restaurantLedger";
import { safeHttpUrl } from "@/lib/safeUrl";

/**
 * Ledger rows: the place, what happened and when, and who says so. For entries
 * with no card to draw, closings above all. A place with no page here is plain
 * text beside its source.
 */
export function RestaurantLedgerList({ entries, today }: { entries: readonly LedgerEntry[]; /** Central date. */ today: string }) {
  return (
    <ul className="max-w-3xl divide-y divide-border rounded-xl border bg-card">
      {entries.map((entry) => {
        const path = ledgerPath(entry);
        const source = ledgerSourceName(entry);
        const href = safeHttpUrl(entry.source_url);
        const facts = [entry.cuisine, entry.city].filter(Boolean).join(", ");
        return (
          <li
            key={`${entry.kind}:${entry.entry_id}`}
            className="flex flex-col px-4 py-2 sm:flex-row sm:items-center sm:justify-between sm:gap-6"
            data-ledger-kind={entry.kind}
          >
            <div className="min-w-0">
              {path ? (
                <Link
                  to={path}
                  className="inline-flex min-h-11 items-center font-semibold text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {entry.name}
                </Link>
              ) : (
                <span className="inline-flex min-h-11 items-center font-semibold text-foreground">{entry.name}</span>
              )}
              {facts && <p className="-mt-2 pb-1 text-sm text-muted-foreground">{facts}</p>}
            </div>
            <p className="flex flex-wrap items-center gap-x-3 text-sm text-foreground sm:shrink-0 sm:justify-end">
              <span>{ledgerLine(entry, today)}</span>
              {source && href && (
                <a
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer nofollow"
                  className="inline-flex min-h-11 items-center text-muted-foreground underline underline-offset-4 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  Source: {source}
                  <span className="sr-only"> for {entry.name} (opens in a new tab)</span>
                </a>
              )}
              {source && !href && <span className="text-muted-foreground">Source: {source}</span>}
            </p>
          </li>
        );
      })}
    </ul>
  );
}

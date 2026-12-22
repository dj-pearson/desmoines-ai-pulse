import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorState } from "@/components/ui/error-state";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  SUBSCRIPTION_SOURCE_RANGES,
  useSubscriptionSources,
  type SourceRow,
  type SubscriptionSourceRange,
} from "@/hooks/useSubscriptionSources";

/** Rows shown before the rest are added up into one. */
const MAX_ROWS = 15;

/** save_searches -> Save searches. The ids are the ones /pricing?from= carries. */
function featureName(id: string): string {
  if (id === "generic") return "Upgrade prompt with no feature";
  const words = id.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

interface SourceTableProps {
  caption: string;
  heading: string;
  rows: SourceRow[];
  name?: (label: string) => string;
}

function SourceTable({ caption, heading, rows, name = (label) => label }: SourceTableProps) {
  const rest = rows.slice(MAX_ROWS);
  const sum = (key: "checkouts" | "active") => rest.reduce((n, row) => n + row[key], 0);
  return (
    <Table>
      <TableCaption className="caption-top mt-0 mb-2 text-left font-medium text-foreground">{caption}</TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead>{heading}</TableHead>
          <TableHead className="text-right">Checkouts</TableHead>
          <TableHead className="text-right">Active now</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.slice(0, MAX_ROWS).map((row) => (
          <TableRow key={row.label ?? ""}>
            <TableCell className="break-words">
              {row.label === null ? <em>Not recorded</em> : name(row.label)}
            </TableCell>
            <TableCell className="text-right tabular-nums">{row.checkouts.toLocaleString()}</TableCell>
            <TableCell className="text-right tabular-nums">{row.active.toLocaleString()}</TableCell>
          </TableRow>
        ))}
        {rest.length > 0 && (
          <TableRow>
            <TableCell>{rest.length} more</TableCell>
            <TableCell className="text-right tabular-nums">{sum("checkouts").toLocaleString()}</TableCell>
            <TableCell className="text-right tabular-nums">{sum("active").toLocaleString()}</TableCell>
          </TableRow>
        )}
      </TableBody>
    </Table>
  );
}

/**
 * Which paywall and which campaign bring subscribers (WEB-ADS-042). It counts
 * subscription rows, not the consented visitors the funnel above it counts,
 * and says so.
 */
export function SubscriptionSourcesPanel() {
  const [days, setDays] = useState<SubscriptionSourceRange>(30);
  const { data, isLoading, error, refetch } = useSubscriptionSources(days);

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <CardTitle>Where subscribers come from</CardTitle>
          <div className="flex gap-1" role="group" aria-label="Time range">
            {SUBSCRIPTION_SOURCE_RANGES.map((range) => (
              <Button
                key={range}
                size="sm"
                variant={range === days ? "default" : "outline"}
                aria-pressed={range === days}
                onClick={() => setDays(range)}
              >
                {range} days
              </Button>
            ))}
          </div>
        </div>
        <CardDescription className="max-w-[75ch]">
          Every member who first subscribed on the website in this period, trials included. The funnel
          above counts only visitors who accepted analytics cookies, so the two won't match. App Store
          and Google Play subscriptions aren't counted.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {error ? (
          <ErrorState
            error={error}
            title="The breakdown didn't load"
            description={`The counts couldn't be read, so this is not zero subscribers. ${error.message ?? ""}`}
            onRetry={() => void refetch()}
          />
        ) : isLoading || !data ? (
          <Skeleton className="h-40 w-full" />
        ) : data.checkouts === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">
            Nobody first subscribed on the website in the last {days} days.
          </p>
        ) : (
          <div className="space-y-4">
            <p className="text-sm">
              {data.checkouts.toLocaleString()} {data.checkouts === 1 ? "checkout" : "checkouts"},{" "}
              {data.active.toLocaleString()} active now.
            </p>
            <div className="grid gap-6 lg:grid-cols-2">
              <SourceTable caption="By paywall" heading="Paywall or page" rows={data.byFeature} name={featureName} />
              <SourceTable caption="By campaign source" heading="utm_source" rows={data.bySource} />
            </div>
            <p className="max-w-[75ch] text-xs text-muted-foreground">
              Not recorded means no label reached the subscription: the link had no tag, no paywall was
              involved, or it began before we stored this. It doesn't mean direct traffic. Active now
              leaves out trials that haven't been billed yet.
            </p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

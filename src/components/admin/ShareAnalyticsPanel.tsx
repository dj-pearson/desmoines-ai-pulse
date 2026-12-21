import { useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useShareAnalytics } from "@/hooks/useShareAnalytics";
import {
  SHARE_ANALYTICS_RANGES,
  type Readable,
  type ShareAnalyticsRange,
} from "@/lib/shareAnalytics";

const PLATFORM_LABELS: Record<string, string> = {
  facebook: "Facebook",
  x: "X",
  linkedin: "LinkedIn",
  whatsapp: "WhatsApp",
  email: "Email",
  sms: "Text message",
  copy: "Copy link",
  native: "Device share sheet",
};

interface UnavailableProps {
  reason: string;
}

function Unavailable({ reason }: UnavailableProps) {
  return <span className="text-sm text-destructive">Unavailable - {reason}</span>;
}

interface FigureProps {
  label: string;
  figure: Readable<number>;
  note?: string;
}

function Figure({ label, figure, note }: FigureProps) {
  return (
    <div className="rounded-xl border p-4" data-testid={`share-figure-${label}`}>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">
        {figure.ok ? figure.value.toLocaleString() : <Unavailable reason={figure.reason} />}
      </div>
      {note && <p className="mt-1 text-xs text-muted-foreground">{note}</p>}
    </div>
  );
}

/**
 * The "Sharing" section of /admin/analytics-dashboard (WEB-SHARE-008): top
 * shared items, shares by platform, and sign-ups that came through a share
 * or a referral link. Every figure the RPC could not read says why.
 */
export function ShareAnalyticsPanel() {
  const [days, setDays] = useState<ShareAnalyticsRange>(30);
  const { data, isLoading } = useShareAnalytics(days);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold">Sharing</h2>
          <p className="text-muted-foreground">
            What people share, where they share it, and who signs up from a share.
          </p>
        </div>
        <div className="flex gap-1" role="group" aria-label="Time range">
          {SHARE_ANALYTICS_RANGES.map((range) => (
            <Button
              key={range}
              size="sm"
              variant={range === days ? "default" : "outline"}
              aria-pressed={range === days}
              onClick={() => setDays(range)}
            >
              Last {range} days
            </Button>
          ))}
        </div>
      </div>

      {isLoading || !data ? (
        <p className="text-sm text-muted-foreground">Loading...</p>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Figure
              label="Shares"
              figure={
                data.byPlatform.ok
                  ? { ok: true, value: data.byPlatform.value.total }
                  : { ok: false, reason: data.byPlatform.reason }
              }
              note="One per person, item and day."
            />
            <Figure
              label="Account sign-ups from a referral link"
              figure={data.accountSignupsFromReferral}
            />
            <Figure
              label="Newsletter sign-ups from a share"
              figure={data.newsletterFromShare}
              note="utm_source=share"
            />
            <Figure
              label="Newsletter sign-ups from an invite"
              figure={data.newsletterFromReferral}
              note="utm_source=referral"
            />
            <Figure label="Visits from shares" figure={data.visitsFromShares} />
            <Figure
              label="Most shares from one source"
              figure={data.busiestSourceShares}
              note="A high number here is one person or script inflating the counts."
            />
            <Figure label="Distinct sources" figure={data.distinctSources} />
          </div>

          <div className="grid gap-6 lg:grid-cols-3">
            <Card className="lg:col-span-2">
              <CardHeader>
                <CardTitle>Top shared items</CardTitle>
                <CardDescription>The 20 most shared in the last {days} days.</CardDescription>
              </CardHeader>
              <CardContent>
                {!data.topItems.ok ? (
                  <Unavailable reason={data.topItems.reason} />
                ) : data.topItems.value.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    No shares were recorded in the last {days} days.
                  </p>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Item</TableHead>
                        <TableHead>Type</TableHead>
                        <TableHead className="text-right">Shares</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {data.topItems.value.map((item) => (
                        <TableRow key={`${item.targetType}:${item.targetId}`}>
                          <TableCell className="max-w-[28ch] truncate">
                            {item.title ?? <span className="font-mono text-xs">{item.targetId}</span>}
                          </TableCell>
                          <TableCell className="capitalize">{item.targetType}</TableCell>
                          <TableCell className="text-right tabular-nums">{item.shares}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Shares by platform</CardTitle>
              </CardHeader>
              <CardContent>
                {!data.byPlatform.ok ? (
                  <Unavailable reason={data.byPlatform.reason} />
                ) : data.byPlatform.value.rows.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    No shares were recorded in the last {days} days.
                  </p>
                ) : (
                  <ul className="space-y-2">
                    {data.byPlatform.value.rows.map((row) => (
                      <li key={row.platform} className="flex justify-between text-sm">
                        <span>{PLATFORM_LABELS[row.platform] ?? row.platform}</span>
                        <span className="tabular-nums">{row.shares}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}

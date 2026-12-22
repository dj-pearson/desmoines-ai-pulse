import { useId, useState, type FormEvent } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { ConfirmBookingLink } from "@/components/admin/ConfirmBookingLink";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { handleError } from "@/lib/errorHandler";
import { checkReservationLink, providerLabel, safeWebUrl } from "@/lib/reservations";
import {
  ADMIN_PAGE_SIZE,
  fetchBookingLinkWorklist,
  saveRestaurantAdminPatch,
  type BookingLinkRow,
} from "@/lib/restaurantAdmin";
import { toast } from "@/lib/toast";

const WORKLIST_KEY = ["admin-booking-links"] as const;

function LookupLink({ href, children }: { href: string | null; children: string }) {
  if (!href) return null;
  return (
    <a className="inline-flex min-h-11 items-center underline" href={href} target="_blank" rel="noopener noreferrer">
      {children}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

function BookingLinkItem({ row, onSaved }: { row: BookingLinkRow; onSaved: () => void }) {
  const id = useId();
  const [url, setUrl] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [askConfirm, setAskConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const link = checkReservationLink(url, { website: row.website, confirmedDirect: confirmed });
    if ("error" in link) {
      setError(link.error);
      setAskConfirm(link.needsConfirm);
      return;
    }
    if (!link.url) {
      setError("Paste a booking link first.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { lockError } = await saveRestaurantAdminPatch(row.id, {
        reservation_url: link.url,
        reservation_provider: link.provider,
      });
      const done = `${row.name} now books through ${providerLabel(link.provider)}`;
      if (lockError) toast.warning(`${done}, but the link could not be locked: ${lockError}`);
      else toast.success(done);
      onSaved();
    } catch (err) {
      handleError(err, { component: "BookingLinkWorklist", action: "save" });
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="py-4">
      <form onSubmit={submit} className="space-y-2" noValidate>
        <h3 className="font-medium">{row.name}</h3>
        <p className="text-sm text-muted-foreground">{[row.location, row.phone].filter(Boolean).join(", ")}</p>
        <div className="flex flex-wrap gap-x-4 text-sm">
          <LookupLink href={safeWebUrl(row.website)}>Website</LookupLink>
          <LookupLink href={safeWebUrl(row.google_maps_uri)}>Google listing</LookupLink>
        </div>
        <Label htmlFor={`${id}-url`}>
          Booking link<span className="sr-only"> for {row.name}</span>
        </Label>
        <div className="flex flex-wrap gap-2">
          <Input
            id={`${id}-url`}
            className="min-h-11 min-w-48 flex-1"
            type="url"
            inputMode="url"
            value={url}
            aria-invalid={error !== null}
            aria-describedby={error ? `${id}-error` : undefined}
            onChange={(e) => {
              setUrl(e.target.value);
              setConfirmed(false);
              setAskConfirm(false);
              setError(null);
            }}
          />
          <Button type="submit" className="min-h-11" disabled={busy} aria-label={`Save booking link for ${row.name}`}>
            Save
          </Button>
        </div>
        {error && (
          <p id={`${id}-error`} role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {askConfirm && <ConfirmBookingLink checked={confirmed} onChange={setConfirmed} />}
      </form>
    </li>
  );
}

/**
 * WEB-FEAT-105: restaurants Google says take reservations that have no direct
 * booking link, worked through one at a time. No link is suggested: nothing we
 * hold says what it is, so the row offers the places to look it up.
 */
export function BookingLinkWorklist() {
  const id = useId();
  const queryClient = useQueryClient();
  const [page, setPage] = useState(0);
  const list = useQuery({
    queryKey: [...WORKLIST_KEY, page],
    queryFn: () => fetchBookingLinkWorklist(page),
    placeholderData: keepPreviousData,
  });
  const total = list.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / ADMIN_PAGE_SIZE));

  const onSaved = () => {
    // The last row of the last page: that page no longer exists.
    if (page > 0 && list.data?.rows.length === 1) setPage(page - 1);
    void queryClient.invalidateQueries({ queryKey: WORKLIST_KEY });
    void queryClient.invalidateQueries({ queryKey: ["restaurant-admin-detail"] });
  };

  return (
    <section aria-labelledby={`${id}-title`} className="space-y-4 rounded-xl border p-4">
      <div>
        <h2 id={`${id}-title`} className="text-lg font-semibold">Booking links to add</h2>
        <p className="max-w-prose text-sm text-muted-foreground">
          Google says these restaurants take reservations, and we have no direct booking link. Find the link on the
          restaurant's website or Google listing and paste it here. Leave a restaurant that only books by phone.
        </p>
      </div>
      {list.error ? (
        <p role="alert" className="text-sm text-destructive">
          Could not load the list: {list.error instanceof Error ? list.error.message : String(list.error)}
        </p>
      ) : (
        <>
          <p className="text-sm text-muted-foreground" aria-live="polite">
            {list.isLoading ? "Loading..." : `${total} restaurant${total === 1 ? "" : "s"} without a booking link`}
          </p>
          <ul className="divide-y">
            {(list.data?.rows ?? []).map((row) => (
              <BookingLinkItem key={row.id} row={row} onSaved={onSaved} />
            ))}
          </ul>
          {pages > 1 && (
            <div className="flex items-center gap-2">
              <Button variant="outline" className="min-h-11" disabled={page === 0} onClick={() => setPage(page - 1)}>
                Previous
              </Button>
              <span className="text-sm">
                Page {page + 1} of {pages}
              </span>
              <Button variant="outline" className="min-h-11" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>
                Next
              </Button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

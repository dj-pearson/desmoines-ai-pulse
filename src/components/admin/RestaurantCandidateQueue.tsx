import { useId, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import {
  approveCandidate,
  CANDIDATE_PAGE,
  candidateMapsLink,
  enrichListings,
  fetchCandidates,
  fetchRejected,
  REJECT_REASONS,
  rejectCandidate,
  type RejectReason,
  type RelatedListing,
  type RestaurantCandidate,
  undoRejection,
} from "@/lib/restaurantCandidates";
import { toast } from "@/lib/toast";

const KEY = "restaurant-candidates";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function ListingLink({ listing }: { listing: RelatedListing }) {
  return (
    <a className="underline" href={`/restaurants/${listing.slug || listing.id}`} target="_blank" rel="noreferrer">
      {listing.name}
    </a>
  );
}

function RejectForm({
  candidate,
  busy,
  onReject,
  onCancel,
}: {
  candidate: RestaurantCandidate;
  busy: boolean;
  onReject: (reason: RejectReason, note: string) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const [reason, setReason] = useState<RejectReason>(candidate.listed ? "duplicate" : "not_restaurant");
  const [note, setNote] = useState("");
  const blocksName = REJECT_REASONS.find((r) => r.value === reason)?.blocksName;
  return (
    <form
      aria-label={`Reject ${candidate.name}`}
      className="max-w-xl space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        onReject(reason, note);
      }}
    >
      <div className="space-y-1">
        <Label htmlFor={`${id}-reason`}>Reason</Label>
        <select
          id={`${id}-reason`}
          autoFocus
          aria-describedby={`${id}-effect`}
          className="block min-h-11 w-full rounded-md border bg-background px-3 text-sm sm:w-64"
          value={reason}
          onChange={(e) => setReason(e.target.value as RejectReason)}
        >
          {REJECT_REASONS.map((r) => (
            <option key={r.value} value={r.value}>
              {r.label}
            </option>
          ))}
        </select>
        <p id={`${id}-effect`} className="text-sm text-muted-foreground">
          {blocksName
            ? `Blocks this place and every other place named exactly "${candidate.name}".`
            : "Blocks this location only. Other branches can still be proposed."}
        </p>
      </div>
      <div className="space-y-1">
        <Label htmlFor={`${id}-note`}>{reason === "other" ? "Note" : "Note (optional)"}</Label>
        <Textarea
          id={`${id}-note`}
          rows={2}
          maxLength={500}
          required={reason === "other"}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="destructive" className="min-h-11" disabled={busy}>
          Reject and block
        </Button>
        <Button type="button" variant="ghost" className="min-h-11" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** The latest rejections, read only when opened. */
function RejectedList() {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const { data, error, isLoading } = useQuery({
    queryKey: [KEY, "rejected"],
    queryFn: fetchRejected,
    enabled: open,
    retry: false,
  });

  async function undo(id: string, name: string) {
    setBusyId(id);
    try {
      const { still_blocked } = await undoRejection(id);
      toast.success(
        still_blocked
          ? `${name} is back in the queue. A separate block on it is still on the do-not-add list.`
          : `${name} is back in the queue`,
      );
    } catch (e) {
      toast.error(`${name}: ${message(e)}`);
    }
    await queryClient.invalidateQueries({ queryKey: [KEY] });
    setBusyId(null);
  }

  return (
    <section aria-labelledby="rejected-heading" className="space-y-3">
      <h2 id="rejected-heading" className="text-lg font-semibold">
        Rejected
      </h2>
      <Button variant="outline" className="min-h-11" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {open ? "Hide rejected places" : "Show rejected places"}
      </Button>
      {open && isLoading && <Skeleton className="h-16 w-full" />}
      {open && error && (
        <p role="alert" className="text-sm text-destructive">
          Could not load rejected places: {message(error)}
        </p>
      )}
      {open && !error && data && (
        <>
          <p className="text-sm text-muted-foreground">
            {data.total === 0
              ? "Nothing has been rejected."
              : `Showing ${data.rows.length} of ${data.total}, latest first. Undo also lifts the block.`}
          </p>
          <ul className="divide-y">
            {data.rows.map((r) => (
              <li key={r.id} aria-label={r.name} className="flex items-center justify-between gap-3 py-3 text-sm">
                <div className="min-w-0">
                  <p className="break-words font-medium">{r.name}</p>
                  <p className="text-muted-foreground">{r.formatted_address ?? "No address from Google"}</p>
                </div>
                <Button
                  variant="outline"
                  className="min-h-11 shrink-0"
                  aria-label={`Undo rejecting ${r.name}`}
                  disabled={busyId !== null}
                  onClick={() => void undo(r.id, r.name)}
                >
                  Undo
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

/**
 * WEB-BE-088. Places the weekly search found that we don't list. Approve adds
 * the listing and runs Google enrichment on it; Reject puts the place on the
 * do-not-add list.
 */
export function RestaurantCandidateQueue() {
  const queryClient = useQueryClient();
  const [limit, setLimit] = useState(CANDIDATE_PAGE);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [waiting, setWaiting] = useState<string[]>([]);
  const [enriching, setEnriching] = useState(false);
  const [enrichReason, setEnrichReason] = useState<string | null>(null);
  // The ids and the lock outlive a render: an approval can land while a call runs.
  const queue = useRef<string[]>([]);
  const running = useRef(false);

  const { data, error, isLoading, isFetching, refetch } = useQuery({
    queryKey: [KEY, limit],
    queryFn: () => fetchCandidates(limit),
    placeholderData: (previous) => previous,
    retry: false,
  });

  async function enrich() {
    if (running.current) return;
    running.current = true;
    setEnriching(true);
    let reason: string | null = null;
    while (queue.current.length > 0 && !reason) {
      const sent = queue.current;
      queue.current = [];
      const result = await enrichListings(sent).catch((e) => ({ left: sent, reason: message(e) }));
      reason = result.reason;
      queue.current = [...result.left, ...queue.current];
    }
    running.current = false;
    setWaiting(queue.current);
    setEnrichReason(reason);
    setEnriching(false);
  }

  async function decide(candidate: RestaurantCandidate, act: () => Promise<string>) {
    setBusyId(candidate.id);
    try {
      toast.success(await act());
      setRejectingId((open) => (open === candidate.id ? null : open));
    } catch (e) {
      toast.error(`${candidate.name}: ${message(e)}`);
    }
    // After a failure too: another admin may have decided it already.
    await queryClient.invalidateQueries({ queryKey: [KEY] });
    setBusyId(null);
  }

  const approve = (c: RestaurantCandidate) =>
    decide(c, async () => {
      const result = await approveCandidate(c.id);
      if (result.outcome === "already_listed") return `${c.name} was already listed. Nothing was added.`;
      queue.current = [...queue.current, result.restaurant_id];
      void enrich();
      return `${c.name} is listed. Getting its details from Google.`;
    });

  const reject = (c: RestaurantCandidate, reason: RejectReason, note: string) =>
    decide(c, async () => {
      await rejectCandidate(c.id, reason, note);
      return `${c.name} rejected`;
    });

  const rows = data?.rows ?? [];
  return (
    <section aria-labelledby="candidates-heading" className="space-y-4">
      <div className="max-w-prose space-y-1">
        <h1 id="candidates-heading" className="text-2xl font-bold">
          Restaurant candidates
        </h1>
        <p className="text-sm text-muted-foreground">
          Places the weekly Google search found that we don't list. Approving publishes the listing straight away, then
          fetches its hours, phone, rating and photo.
        </p>
      </div>

      {waiting.length > 0 && !enriching && (
        <div role="status" className="space-y-2 rounded-xl bg-muted p-4 text-sm">
          <p>
            {waiting.length === 1 ? "1 approved listing has" : `${waiting.length} approved listings have`} no Google
            details yet: {enrichReason ?? "enrichment did not finish"}. The daily enrichment job also picks these up.
          </p>
          <Button variant="outline" className="min-h-11" onClick={() => void enrich()}>
            Try again
          </Button>
        </div>
      )}

      {isLoading && (
        <div className="space-y-3" aria-label="Loading candidates">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      )}
      {error && (
        <div role="alert" className="space-y-2">
          <p className="text-sm text-destructive">Could not load the queue: {message(error)}</p>
          <Button variant="outline" className="min-h-11" onClick={() => void refetch()}>
            Try again
          </Button>
        </div>
      )}
      {!error && data && rows.length === 0 && (
        <p className="text-sm text-muted-foreground">Nothing to review. The search runs once a week.</p>
      )}

      {!error && rows.length > 0 && (
        <>
          <p className="text-sm text-muted-foreground">
            Showing {rows.length} of {data?.total} waiting, newest first.
          </p>
          <ul className="divide-y border-y">
            {rows.map((c) => (
              <li key={c.id} aria-label={c.name} className="space-y-3 py-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 space-y-1 text-sm">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <h2 className="break-words text-base font-semibold">{c.name}</h2>
                      {c.primary_type && <Badge variant="outline">{c.primary_type.replace(/_/g, " ")}</Badge>}
                    </div>
                    <p>{c.formatted_address ?? "No address from Google"}</p>
                    <a
                      className="inline-flex min-h-11 items-center gap-1 underline sm:min-h-0"
                      href={candidateMapsLink(c)}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Google Maps <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </a>
                    {c.listed ? (
                      <p className="font-medium">
                        Already listed as <ListingLink listing={c.listed} />. Approving only clears it from this queue.
                      </p>
                    ) : (
                      c.sameName.map((l) => (
                        <p key={l.id}>
                          <span className="font-medium">{l.google_place_id ? "Same name: " : "Possible duplicate: "}</span>
                          <ListingLink listing={l} />, {l.location ?? "no address on file"}
                          {!l.google_place_id && " (that listing isn't linked to Google)"}
                        </p>
                      ))
                    )}
                  </div>
                  {rejectingId !== c.id && (
                    <div className="flex shrink-0 gap-2">
                      <Button
                        className="min-h-11"
                        aria-label={`Approve ${c.name}`}
                        disabled={busyId !== null}
                        onClick={() => void approve(c)}
                      >
                        Approve
                      </Button>
                      <Button
                        variant="outline"
                        className="min-h-11"
                        aria-label={`Reject ${c.name}`}
                        disabled={busyId !== null}
                        onClick={() => setRejectingId(c.id)}
                      >
                        Reject
                      </Button>
                    </div>
                  )}
                </div>
                {rejectingId === c.id && (
                  <RejectForm
                    candidate={c}
                    busy={busyId !== null}
                    onReject={(reason, note) => void reject(c, reason, note)}
                    onCancel={() => setRejectingId(null)}
                  />
                )}
              </li>
            ))}
          </ul>
          {data && data.total > rows.length && (
            <Button
              variant="outline"
              className="min-h-11"
              disabled={isFetching}
              onClick={() => setLimit((n) => n + CANDIDATE_PAGE)}
            >
              Show {Math.min(CANDIDATE_PAGE, data.total - rows.length)} more
            </Button>
          )}
        </>
      )}

      <RejectedList />
    </section>
  );
}

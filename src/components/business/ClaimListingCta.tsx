import { useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { useAuth } from "@/hooks/useAuth";
import {
  useBusinessClaim,
  useClaimListing,
  type ListingType,
} from "@/hooks/useBusinessClaim";
import { isRpcMissing, publishesDirectly } from "@/hooks/useMyBusinessClaims";
import { handleError } from "@/lib/errorHandler";
import { describeClaimFailure } from "@/lib/claimFailure";
import { toast } from "@/lib/toast";
import { BadgeCheck, Building2, Clock } from "lucide-react";

interface ClaimListingCtaProps {
  listingType: ListingType;
  listingId: string;
  listingName: string;
}

/**
 * "Own this business?" (WEB-ADS-009 AC3/AC4).
 *
 * Four states, and the one that matters is PENDING. Verification is an email
 * domain match against the listing's own website, so a gmail address - which is
 * most small businesses - lands in the admin queue. Telling that owner their
 * claim is "verified" would be the same class of claim as the approval email
 * that said an event was live when nothing published it.
 *
 * Signed-out visitors see the CTA and are sent to /auth, with a redirect back
 * to this page. Hiding it would mean the one person most likely to click it
 * never learns the feature exists.
 *
 * Until migration 20260920000005 is applied, claim_listing does not exist and
 * PostgREST answers PGRST202. That shows as "Claims open soon", not as
 * PostgREST's "Could not find the function..." (eat-drink pass 2, WP3.10).
 * The page hides this block for a closed place.
 */
export function ClaimListingCta({ listingType, listingId, listingName }: ClaimListingCtaProps) {
  const { isAuthenticated } = useAuth();
  const location = useLocation();
  const { data: claim } = useBusinessClaim(listingType, listingId);
  const claimListing = useClaimListing();
  const [busy, setBusy] = useState(false);
  const [claimsUnavailable, setClaimsUnavailable] = useState(false);
  const [claimedByOther, setClaimedByOther] = useState(false);
  const here = `${location.pathname}${location.search}`;

  if (claim?.status === "verified" && listingType === "venue") {
    // A venue has no stats, photo or sponsored slot to manage; what the claim
    // is for is events (LEAP-003).
    return (
      <Card className="border-emerald-500/30 bg-emerald-500/5">
        <CardContent className="flex flex-wrap items-center gap-3 py-4">
          <BadgeCheck className="h-5 w-5 text-emerald-600" aria-hidden="true" />
          <p className="text-sm">
            {publishesDirectly(claim)
              ? `You're the organizer for ${listingName}. Events you submit here publish once our automatic checks pass.`
              : `You manage ${listingName}. Your events still go through normal review until our team approves you to publish directly.`}
          </p>
          <Button size="sm" variant="outline" className="min-h-11" asChild>
            <Link to="/submit-event">Submit an event</Link>
          </Button>
        </CardContent>
      </Card>
    );
  }

  if (claim?.status === "verified") {
    return (
      <Card className="border-emerald-500/30 bg-emerald-500/5">
        <CardContent className="flex flex-wrap items-center gap-3 py-4">
          <BadgeCheck className="h-5 w-5 text-emerald-600" aria-hidden="true" />
          {/* "Go live without review" was true of the edit and not of what
              happens next: a nightly Google refresh can overwrite it until the
              owner-edit guard (plan D-E7) ships. */}
          <p className="text-sm">
            You manage this listing. Your edits show here right away, but a later refresh from
            Google data can replace them, so check back after you change something.
          </p>
          <Button size="sm" variant="outline" className="min-h-11" asChild>
            <Link to="/business">Manage your listings</Link>
          </Button>
          {/* AC4's second half: the listing is already chosen. */}
          <Button size="sm" variant="outline" className="min-h-11" asChild>
            <Link to={`/advertise?listing_type=${listingType}&listing_id=${listingId}`}>
              Promote this listing
            </Link>
          </Button>
        </CardContent>
      </Card>
    );
  }

  if (claim?.status === "pending") {
    return (
      <Card className="border-amber-500/30 bg-amber-500/5">
        <CardContent className="flex items-center gap-3 py-4">
          <Clock className="h-5 w-5 text-amber-600" aria-hidden="true" />
          <p className="text-sm">
            Your claim on {listingName} is with our team. We could not match your email to the
            website on this listing, so a person is checking it.
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardContent className="flex flex-wrap items-center justify-between gap-3 py-4">
        <div className="flex items-center gap-3">
          <Building2 className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
          <p className="text-sm">
            {listingType === "venue" ? (
              <>
                <span className="font-medium">Run this venue?</span> Claim {listingName}. Once our team
                approves you, your events publish without waiting for review.
              </>
            ) : (
              <>
                <span className="font-medium">Own this business?</span> Claim {listingName} to keep its
                details right.
              </>
            )}
          </p>
        </div>
        {claimedByOther ? (
          <p className="text-sm text-muted-foreground" role="status">
            Someone has already verified this listing.{" "}
            <Link to="/contact" className="font-medium text-primary underline-offset-4 hover:underline">
              Contact us
            </Link>{" "}
            if that should be you.
          </p>
        ) : claimsUnavailable ? (
          <p className="text-sm text-muted-foreground" role="status">
            Claims open soon.
          </p>
        ) : isAuthenticated ? (
          <Button
            size="sm"
            className="min-h-11"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                const status = await claimListing.mutateAsync({ listingType, listingId });
                toast.success(
                  status === "verified"
                    ? "Verified from your email domain. You manage this listing now."
                    : "Claim submitted. We will check it and get back to you.",
                );
              } catch (err) {
                if (isRpcMissing(err)) {
                  setClaimsUnavailable(true);
                  toast.info("Claims open soon. We aren't taking them yet.");
                  return;
                }
                // Never the server's text: it carries the function name, an
                // index name or "Failed to fetch" (src/lib/claimFailure.ts).
                const failure = describeClaimFailure(err);
                if (failure.kind === "already_claimed") {
                  // An expected refusal, not a fault. Stop offering a button
                  // that can only fail the same way again.
                  setClaimedByOther(true);
                  toast.error(failure.message);
                  return;
                }
                if (failure.kind === "own_claim_open") {
                  toast.info(failure.message);
                  return;
                }
                handleError(err, {
                  component: "ClaimListingCta",
                  action: "claimListing",
                  metadata: { listingType, listingId, failure: failure.kind },
                });
                toast.error(failure.message);
              } finally {
                setBusy(false);
              }
            }}
          >
            Claim this listing
          </Button>
        ) : (
          <Button size="sm" variant="outline" className="min-h-11" asChild>
            <Link to={`/auth?redirect=${encodeURIComponent(here)}`}>Sign in to claim</Link>
          </Button>
        )}
      </CardContent>
    </Card>
  );
}

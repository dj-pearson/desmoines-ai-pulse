import { useCallback, useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useOptionalAuthState } from "@/contexts/AuthContext";
import { useCopySharedTrip } from "@/hooks/useCopySharedTrip";
import { copyAuthHref, plannerPathForTrip, wantsCopy, withoutCopyParam } from "@/lib/copySharedTrip";
import { handleError } from "@/lib/errorHandler";
import { requestSharePrompt, sharePromptKey } from "@/lib/sharePrompt";
import { toast } from "@/lib/toast";

interface CopySharedTripButtonProps {
  /** The shared plan's share code, from /trips/shared/:code. */
  code: string;
}

/**
 * "Copy this plan" on a shared plan (WEB-SHARE-004). Signed in, it copies the
 * plan into the visitor's own trips and opens the copy in /trip-planner.
 * Signed out, it sends them to sign up with a return path carrying ?copy=1,
 * and the copy runs as soon as they are back with a session. A successful
 * copy asks for the share prompt on the copy (WEB-SHARE-010).
 */
export function CopySharedTripButton({ code }: CopySharedTripButtonProps) {
  const auth = useOptionalAuthState();
  const user = auth?.user ?? null;
  const authLoading = auth?.isLoading ?? false;
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const copy = useCopySharedTrip();
  const resumed = useRef(false);

  const runCopy = useCallback(async () => {
    try {
      const tripId = await copy.mutateAsync(code);
      if (!tripId) {
        toast.error("This plan isn't shared anymore, so it can't be copied.");
        return;
      }
      toast.success("Saved a copy to your trips. It's yours to edit.");
      // WEB-SHARE-010: saving a trip is intent to go. Requested before the
      // navigation so the planner's SharePrompt claims it when it mounts.
      requestSharePrompt(sharePromptKey("trip", tripId));
      navigate(plannerPathForTrip(tripId));
    } catch (error) {
      handleError(error, { component: "CopySharedTripButton", action: "copySharedTrip" });
      toast.error("We couldn't copy this plan. Please try again.");
    }
    // copy.mutateAsync is stable across renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code, navigate]);

  // Back from /auth with ?copy=1: finish the copy once, and drop the flag
  // first so a reload or the back button cannot make a second copy.
  useEffect(() => {
    if (resumed.current || authLoading || !user || !wantsCopy(search)) return;
    resumed.current = true;
    navigate({ pathname, search: withoutCopyParam(search) }, { replace: true });
    void runCopy();
  }, [authLoading, user, search, pathname, navigate, runCopy]);

  const handleClick = () => {
    if (!user) {
      navigate(copyAuthHref(pathname, search));
      return;
    }
    void runCopy();
  };

  return (
    <Button
      type="button"
      variant="outline"
      className="min-h-11"
      onClick={handleClick}
      disabled={authLoading || copy.isPending}
      data-copy-shared-trip
    >
      <Copy className="mr-2 h-4 w-4" aria-hidden="true" />
      {copy.isPending ? "Copying..." : "Copy this plan"}
    </Button>
  );
}

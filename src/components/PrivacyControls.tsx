/**
 * PrivacyControls
 *
 * Self-service privacy panel for logged-in users. Implements the core data
 * subject rights required by modern privacy laws:
 *
 *  - Right to access / portability — download a machine-readable copy of your
 *    personal data (CCPA/CPRA §1798.100, §1798.130; GDPR Art. 15, 20;
 *    VCDPA, CPA, CTDPA equivalents).
 *  - Right to delete — fully erase your account and associated personal data
 *    (CCPA §1798.105; GDPR Art. 17; Apple App Store Review §5.1.1(v)).
 *  - Right to opt out of "sale/sharing" / targeted advertising — managed via
 *    the cookie consent banner; we reference it here for discoverability.
 *
 * Notes:
 *  - Deletion uses the two-step confirmation-token flow exposed by the
 *    delete-user-account edge function (SEC-025). The server generates a
 *    token, and the same client confirms it to prevent CSRF-style mistakes.
 *  - Export is DataExportSection, built by the export-user-data function.
 *    What the "delete" flow keeps is RETAINED_TABLES in
 *    supabase/functions/_shared/userDataTables.ts, listed for users on
 *    /account/delete and in the Privacy Policy (WEB-LEGAL-015).
 */

import { useState } from "react";
import { Link } from "react-router-dom";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { DataExportSection } from "@/components/account/DataExportSection";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import { handleError } from "@/lib/errorHandler";
import { readFunctionFailure, type FunctionFailure } from "@/lib/edgeFunctionFailure";
import { formatInCentralTime } from "@/lib/timezone";
import { reopenConsentBanner } from "@/lib/cookieConsent";
import {
  Shield,
  Trash2,
  ShieldCheck,
  AlertTriangle,
  Loader2,
} from "lucide-react";

interface DeletionResult {
  complete?: boolean;
  storage_incomplete?: string[];
  tables_incomplete?: string[];
  store_subscriptions_still_active?: { platform: string; manageUrl: string }[];
}

type DeleteStep = "idle" | "requesting" | "requested" | "deleting";

export function PrivacyControls() {
  const { user, logout } = useAuth();
  const { toast } = useToast();
  const [deleteStep, setDeleteStep] = useState<DeleteStep>("idle");
  const [confirmationToken, setConfirmationToken] = useState<string | null>(null);
  const [tokenExpiresAt, setTokenExpiresAt] = useState<string | null>(null);
  const [deleteFailure, setDeleteFailure] = useState<FunctionFailure | null>(null);

  const requestDeletion = async () => {
    if (!user) return;
    setDeleteFailure(null);
    // "requesting" until the token exists, so Confirm can never render against
    // a token that hasn't arrived (or never will).
    setDeleteStep("requesting");
    try {
      const { data, error } = await supabase.functions.invoke(
        "delete-user-account",
        {
          body: { action: "request" },
        }
      );
      if (error) throw error;
      const reply = data as { confirmation_token?: string; expires_at?: string } | null;
      if (!reply?.confirmation_token) {
        throw new Error("Server did not return a confirmation token.");
      }
      setConfirmationToken(reply.confirmation_token);
      setTokenExpiresAt(reply.expires_at ?? null);
      setDeleteStep("requested");
    } catch (err) {
      handleError(err, { component: "PrivacyControls", action: "requestDeletion" });
      const failure = await readFunctionFailure(
        err,
        "We couldn't start the deletion. Try again, or email privacy@desmoinesinsider.com.",
      );
      setDeleteStep("idle");
      setDeleteFailure(failure);
    }
  };

  const confirmDeletion = async () => {
    if (!confirmationToken) return;
    setDeleteFailure(null);
    setDeleteStep("deleting");
    try {
      const { data, error } = await supabase.functions.invoke("delete-user-account", {
        body: { action: "confirm", confirmation_token: confirmationToken },
      });
      if (error) throw error;

      const result = (data ?? {}) as DeletionResult;

      // WEB-AUTH-006 AC3. An App Store or Play subscription cannot be cancelled
      // from a server -- Apple and Google own it -- so the account can be gone
      // while the charge continues. Saying nothing here would let someone
      // believe deleting the account stopped it, which is the same failure this
      // story is about, one platform over.
      const stillActive = result.store_subscriptions_still_active ?? [];

      // WP5 item 9. The server reports whether every row and file went; only a
      // `complete: true` earns the word "permanently". A partial erasure still
      // removed the sign-in, so the account is gone either way.
      const fullyErased =
        result.complete === true &&
        !(result.storage_incomplete?.length || result.tables_incomplete?.length);

      if (stillActive.length > 0) {
        const where = stillActive
          .map((s) => (s.platform === "ios" ? "the App Store" : "Google Play"))
          .join(" and ");
        toast({
          title: "Account deleted. Your subscription is still active",
          description:
            `Your account is gone, but your subscription was bought through ${where} ` +
            `and only ${where} can cancel it. Open your subscriptions there to stop the charge: ` +
            stillActive.map((s) => s.manageUrl).join(" "),
          // No auto-dismiss: this is the one message the reader has to act on,
          // and the redirect below takes the page away.
          duration: 60000,
          variant: "destructive",
        });
        // Give them time to read it and follow the link before the redirect.
        await new Promise((resolve) => setTimeout(resolve, 8000));
      } else if (fullyErased) {
        toast({
          title: "Account deleted",
          description:
            "Your account and associated personal data have been permanently deleted.",
        });
      } else {
        toast({
          title: "Account deleted",
          description:
            "You can no longer sign in to this account. Some of its records are still being removed; " +
            "email privacy@desmoinesinsider.com if you want confirmation when that's finished.",
          duration: 20000,
        });
        await new Promise((resolve) => setTimeout(resolve, 4000));
      }

      // Sign out locally; the server-side auth record is already gone.
      await logout();
      window.location.href = "/";
    } catch (err) {
      handleError(err, { component: "PrivacyControls", action: "confirmDeletion" });
      const failure = await readFunctionFailure(
        err,
        "Your confirmation may have expired. Start again to get a new one.",
      );
      setDeleteFailure(failure);
      // A refused deletion changed nothing, so the flow starts over rather than
      // offering the same token again.
      setDeleteStep("idle");
      setConfirmationToken(null);
      setTokenExpiresAt(null);
    }
  };

  const cancelDeletion = () => {
    setDeleteStep("idle");
    setConfirmationToken(null);
    setTokenExpiresAt(null);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Shield className="h-5 w-5" />
          Privacy &amp; Data Controls
        </CardTitle>
        <CardDescription>
          Exercise your privacy rights under the CCPA, GDPR, and other applicable
          laws. These actions apply to your Des Moines Insider account only.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <DataExportSection />

        {/* Opt-out cross-link */}
        <div className="rounded-lg border p-4 space-y-2">
          <div className="flex items-start gap-3">
            <ShieldCheck
              className="h-5 w-5 text-primary mt-0.5"
              aria-hidden="true"
            />
            <div className="flex-1">
              <h3 className="font-semibold text-foreground">
                Do Not Sell or Share My Personal Information
              </h3>
              <p className="text-sm text-muted-foreground">
                We do not sell personal information for money. We do allow some
                third-party analytics and advertising partners to process site
                activity, which may be considered &quot;sharing&quot; under the
                CCPA/CPRA. You can turn this off from the cookie preferences
                panel, and we automatically honor the Global Privacy Control
                (GPC) signal.
              </p>
            </div>
          </div>
          <Button variant="outline" onClick={reopenConsentBanner}>
            Manage cookie preferences
          </Button>
        </div>

        {/* Delete */}
        <div className="rounded-lg border border-destructive/30 p-4 space-y-3">
          <div className="flex items-start gap-3">
            <Trash2
              className="h-5 w-5 text-destructive mt-0.5"
              aria-hidden="true"
            />
            <div className="flex-1">
              <h3 className="font-semibold text-foreground">
                Delete my account
              </h3>
              <p className="text-sm text-muted-foreground">
                Permanently erase your account and the personal data associated
                with it. This cannot be undone. A few records are kept
                afterwards (consent records, security logs, ad-impression
                counts that no longer identify you and, for advertisers,
                billing records); the full list is
                on our{" "}
                <Link to="/account/delete" className="underline">
                  account deletion page
                </Link>
                .
              </p>
            </div>
          </div>

          {deleteStep === "idle" && (
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button variant="destructive">
                  <Trash2 className="h-4 w-4 mr-2" />
                  Delete my account
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>
                    Delete your account permanently?
                  </AlertDialogTitle>
                  <AlertDialogDescription asChild>
                    <div className="space-y-3 text-sm">
                      <p>
                        This will permanently remove your profile, favorites,
                        reviews, ratings, submitted events, and subscription
                        records. Active paid subscriptions will be canceled, but
                        any refunds will follow the policy in our Terms of
                        Service.
                      </p>
                      <Alert variant="destructive">
                        <AlertTriangle className="h-4 w-4" />
                        <AlertDescription>
                          This action cannot be reversed. You will need to
                          create a new account to use Des Moines Insider again.
                        </AlertDescription>
                      </Alert>
                    </div>
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Keep my account</AlertDialogCancel>
                  <AlertDialogAction
                    onClick={requestDeletion}
                    className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                  >
                    Continue
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          )}

          {deleteStep === "requesting" && (
            <Alert>
              <Loader2 className="h-4 w-4 animate-spin" />
              <AlertDescription>Preparing your confirmation...</AlertDescription>
            </Alert>
          )}

          {deleteStep === "requested" && confirmationToken && (
            <Alert>
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription className="space-y-3">
                <p>
                  Last step. Confirm to delete your account now
                  {tokenExpiresAt
                    ? `; this confirmation works until ${formatInCentralTime(tokenExpiresAt, "h:mm a")} Central`
                    : ""}
                  .
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" onClick={cancelDeletion}>
                    Cancel
                  </Button>
                  <Button variant="destructive" onClick={confirmDeletion}>
                    Confirm deletion
                  </Button>
                </div>
              </AlertDescription>
            </Alert>
          )}

          {deleteFailure && deleteStep === "idle" && (
            <Alert variant="destructive" role="alert">
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription className="space-y-2">
                <p>{deleteFailure.message}</p>
                {deleteFailure.code === "BILLING_TEARDOWN_FAILED" && (
                  <p>
                    Your account has not been deleted and your subscription is still active.{" "}
                    <Link to="/subscription" className="underline">
                      Manage your subscription
                    </Link>{" "}
                    to cancel it, then try again.
                  </p>
                )}
              </AlertDescription>
            </Alert>
          )}

          {deleteStep === "deleting" && (
            <Alert>
              <Loader2 className="h-4 w-4 animate-spin" />
              <AlertDescription>
                Deleting your account and associated data...
              </AlertDescription>
            </Alert>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

export default PrivacyControls;

import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useMySessions, useRevokeSession, type SignedInSession } from "@/hooks/useMySessions";
import { useToast } from "@/hooks/use-toast";
import { describeSessionDevice, sessionDay } from "@/lib/sessionDevice";

/** A session that was never logged out stays in the list, so it can be long. */
const SHOWN_AT_FIRST = 5;

/**
 * Where this account is signed in, each session with its own sign-out.
 *
 * Renders nothing when the database has no list_my_sessions yet: "Sign out of
 * other devices" below it still works, and an error about a missing function
 * would help nobody.
 */
export function SignedInDevices() {
  const { data: sessions, isPending, isError, refetch, isFetching } = useMySessions();
  const revoke = useRevokeSession();
  const { toast } = useToast();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [showAll, setShowAll] = useState(false);

  if (sessions === null) return null;

  const signOut = (session: SignedInSession) => {
    const device = describeSessionDevice(session.user_agent);
    revoke.mutate(session.session_id, {
      onSuccess: (ended) => {
        // The button that had focus is gone with its row.
        headingRef.current?.focus();
        toast(
          ended
            ? {
                title: `${device} signed out`,
                description: "It can't renew its sign-in. A page already open there may keep working for up to an hour.",
              }
            : { title: "Already signed out", description: `${device} was no longer signed in.` },
        );
      },
      onError: () =>
        toast({
          title: `Couldn't sign out ${device}`,
          description: "It is still signed in. Try again in a moment.",
          variant: "destructive",
        }),
    });
  };

  return (
    <section aria-labelledby="signed-in-devices" className="space-y-3">
      <h3
        id="signed-in-devices"
        ref={headingRef}
        tabIndex={-1}
        className="rounded-sm font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        Where you're signed in
      </h3>

      {isPending ? (
        <div role="status" className="space-y-3">
          <span className="sr-only">Loading your signed-in devices</span>
          <Skeleton className="h-11 w-full" />
          <Skeleton className="h-11 w-full" />
        </div>
      ) : isError ? (
        <div role="alert" className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-muted-foreground">
            We couldn't load your signed-in devices. That doesn't mean there are none.
          </p>
          <Button variant="outline" onClick={() => void refetch()} disabled={isFetching} className="sm:shrink-0">
            {isFetching ? "Loading..." : "Try again"}
          </Button>
        </div>
      ) : sessions.length === 0 ? (
        // The caller has a session, so an empty list is not "no devices".
        <p className="text-sm text-muted-foreground">No signed-in devices came back. Reload the page to check again.</p>
      ) : (
        <>
          <ul className="divide-y divide-border">
            {(showAll ? sessions : sessions.slice(0, SHOWN_AT_FIRST)).map((session) => {
              const device = describeSessionDevice(session.user_agent);
              const seen = `Last active ${sessionDay(session.last_active_at)}, signed in ${sessionDay(session.signed_in_at)}`;
              const busy = revoke.isPending && revoke.variables === session.session_id;
              return (
                <li key={session.session_id} className="flex items-center justify-between gap-4 py-3 first:pt-0 last:pb-0">
                  <div className="min-w-0">
                    <p className="font-medium">{device}</p>
                    <p className="text-sm text-muted-foreground">{session.is_current ? "This device" : seen}</p>
                  </div>
                  {!session.is_current && (
                    <Button
                      variant="outline"
                      className="min-h-[44px] shrink-0"
                      disabled={revoke.isPending}
                      onClick={() => signOut(session)}
                      aria-label={`Sign out ${device}. ${seen}.`}
                    >
                      {busy ? "Signing out..." : "Sign out"}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
          {!showAll && sessions.length > SHOWN_AT_FIRST && (
            <Button
              variant="outline"
              className="min-h-[44px]"
              onClick={() => {
                setShowAll(true);
                // This button goes away; the list starts under the heading.
                headingRef.current?.focus();
              }}
            >
              Show {sessions.length - SHOWN_AT_FIRST} older
            </Button>
          )}
        </>
      )}
    </section>
  );
}

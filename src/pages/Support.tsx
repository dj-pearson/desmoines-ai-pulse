import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import { Breadcrumbs } from "@/components/ui/breadcrumbs";
import { Button } from "@/components/ui/button";
import SupportChat from "@/components/support/SupportChat";
import { SupportRequests } from "@/components/support/SupportRequests";
import SEOHead from "@/components/SEOHead";
import { supportRequestsKey } from "@/hooks/useSupportRequests";
import { useAuth } from "@/hooks/useAuth";

export default function Support() {
  const { user, isLoading } = useAuth();
  const queryClient = useQueryClient();
  const location = useLocation();
  const [params] = useSearchParams();
  // Decided on arrival: opening a row sets ?ticket too, and must not move the
  // section somebody is reading.
  const cameForTicket = useRef(params.has("ticket")).current;

  // Settings links to #your-requests, which exists only once the session has
  // resolved, after the browser's own jump.
  useEffect(() => {
    if (user && location.hash === "#your-requests") {
      document.getElementById("your-requests")?.scrollIntoView?.({ block: "start" });
    }
  }, [user, location.hash]);

  const requests = user ? (
    <SupportRequests />
  ) : cameForTicket && !isLoading ? (
    <div className="rounded-xl border bg-card p-4">
      <p className="mb-3">Sign in to read this conversation and reply.</p>
      <Button asChild className="min-h-11">
        <Link to={`/auth?redirect=${encodeURIComponent(location.pathname + location.search)}`}>Sign in</Link>
      </Button>
    </div>
  ) : null;

  const chat = (
    <SupportChat
      onTicketOpened={() => void queryClient.invalidateQueries({ queryKey: supportRequestsKey(user?.id) })}
    />
  );

  return (
    <>
      <SEOHead
        title="Support - Des Moines Insider"
        description="Get help with your account, subscription, events, and more. Chat with our support assistant or connect with a human."
        keywords={["Des Moines Insider support", "help", "customer service", "contact support"]}
      />
      <div className="min-h-screen bg-background">
        <div className="container mx-auto px-4 py-8">
          <div className="mx-auto max-w-2xl">
            <Breadcrumbs className="mb-4" items={[{ label: "Home", href: "/" }, { label: "Support" }]} />
            <div className="mb-6 text-center">
              <h1 className="text-2xl font-bold sm:text-3xl">How can we help?</h1>
              <p className="mt-2 text-muted-foreground">
                Our assistant answers from the help center, and can pass your question to a person.
              </p>
            </div>
            <div className="space-y-8">
              {cameForTicket ? (
                <>
                  {requests}
                  {chat}
                </>
              ) : (
                <>
                  {chat}
                  {requests}
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </>
  );
}

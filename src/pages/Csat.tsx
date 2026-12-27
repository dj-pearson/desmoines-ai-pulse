import { Link, Navigate, useLocation, useSearchParams } from "react-router-dom";
import SEOHead from "@/components/SEOHead";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { SupportRating } from "@/components/support/SupportRating";
import { useAuth } from "@/hooks/useAuth";

/**
 * /csat?ticket=<id>[&score=N], from the rating prompt. support-csat-submit
 * takes a rating from the ticket's owner only, so a signed-out visitor signs in
 * first and comes back here with the tapped score still in the URL.
 */
export default function Csat() {
  const [params] = useSearchParams();
  const location = useLocation();
  const { user, isLoading } = useAuth();
  const ticketId = params.get("ticket");

  if (ticketId && !isLoading && !user) {
    return <Navigate to={`/auth?redirect=${encodeURIComponent(location.pathname + location.search)}`} replace />;
  }

  return (
    <>
      <SEOHead title="Rate your support experience - Des Moines Insider" description="Tell us how we did." />
      <div className="min-h-screen bg-background">
        <div className="container mx-auto px-4 py-12">
          <Card className="mx-auto max-w-md">
            <CardHeader>
              <h1 className="text-xl font-semibold leading-tight">Rate your support experience</h1>
              <CardDescription>It goes to the people who answer support.</CardDescription>
            </CardHeader>
            <CardContent>
              {!ticketId ? (
                <p className="text-sm text-muted-foreground">
                  This link is missing its support request. You can rate a finished one under{" "}
                  <Link to="/support#your-requests" className="text-foreground underline underline-offset-2">
                    your requests
                  </Link>
                  .
                </p>
              ) : isLoading ? (
                <Skeleton className="h-32 w-full" />
              ) : (
                <SupportRating key={ticketId} ticketId={ticketId} tappedScore={Number(params.get("score")) || undefined} />
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </>
  );
}

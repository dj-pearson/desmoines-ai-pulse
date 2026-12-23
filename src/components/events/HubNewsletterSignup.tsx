import { Link } from "react-router-dom";
import { NewsletterSignup } from "@/components/NewsletterSignup";
import { HUB_NEWSLETTER_BODY, HUB_NEWSLETTER_HEADING } from "@/content/newsletterCopy";
import type { NewsletterSource } from "@/lib/newsletterSources";
import { cn } from "@/lib/utils";

interface HubNewsletterSignupProps {
  /** Which hub this is, so /admin's Source column can compare them. */
  source: Extract<NewsletterSource, "weekend_hub" | "today_hub" | "events_hub">;
  className?: string;
}

/**
 * The newsletter signup under an events hub's results (WEB-ADS-044). The only
 * form on these pages was the footer's, below several screens of links on a
 * phone.
 *
 * A page that renders this calls useSiteFooter({ newsletter: false }), which
 * drops the footer's form so the page has one signup. That takes the footer's
 * consent line with it, so the line is repeated here.
 */
export function HubNewsletterSignup({ source, className }: HubNewsletterSignupProps) {
  return (
    <section
      aria-labelledby="hub-newsletter"
      data-newsletter-source={source}
      className={cn(
        "grid gap-4 rounded-xl border bg-card p-5 text-card-foreground md:grid-cols-2 md:items-center md:gap-8 md:p-6",
        className,
      )}
    >
      <div>
        <h2 id="hub-newsletter" className="mb-1 text-balance text-xl font-bold md:text-2xl">
          {HUB_NEWSLETTER_HEADING}
        </h2>
        <p className="max-w-prose text-muted-foreground">{HUB_NEWSLETTER_BODY}</p>
      </div>
      <div>
        <NewsletterSignup variant="compact" source={source} />
        <p className="mt-2 text-xs text-muted-foreground">
          Free. By subscribing you agree to receive marketing emails from Des Moines Insider and
          acknowledge our{" "}
          <Link to="/privacy-policy" className="underline underline-offset-2 hover:text-foreground">
            Privacy Policy
          </Link>
          . Every email includes a one-click unsubscribe link.
        </p>
      </div>
    </section>
  );
}

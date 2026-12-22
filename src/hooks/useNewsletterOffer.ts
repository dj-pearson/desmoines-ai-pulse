import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { isDateOnly } from "@/lib/dateOnly";

/** One weekly digest issue: the Tuesday it goes out, and whether it can still be bought. */
export interface NewsletterIssue {
  date: string;
  open: boolean;
}

export interface NewsletterOffer {
  /** The rate card's price per issue. For display; checkout re-prices it. */
  issuePrice: number;
  issues: NewsletterIssue[];
  /** Active, confirmed subscribers. Null means it couldn't be read, which is not 0. */
  subscribers: number | null;
}

export const NEWSLETTER_OFFER_KEY = ["newsletter-sponsor-offer"] as const;

/** Null for anything that isn't a sellable offer, so a bad answer sells nothing. */
export function parseNewsletterOffer(raw: unknown): NewsletterOffer | null {
  if (!raw || typeof raw !== "object") return null;
  const { issue_price, issues, subscribers } = raw as Record<string, unknown>;
  const issuePrice = Number(issue_price);
  if (!Number.isFinite(issuePrice) || issuePrice <= 0 || !Array.isArray(issues)) return null;
  return {
    issuePrice,
    issues: issues
      .filter((i): i is NewsletterIssue => typeof i?.date === "string" && isDateOnly(i.date))
      .map((i) => ({ date: i.date, open: i.open === true })),
    subscribers: typeof subscribers === "number" && subscribers >= 0 ? subscribers : null,
  };
}

/**
 * The digest sponsor slot (LEAP-001), or null when it isn't on sale: the RPC
 * answers null while the rate is inactive and PGRST202 until migration
 * 20261223120010 is applied. `as never` until types.ts is regenerated.
 */
export function useNewsletterOffer() {
  return useQuery({
    queryKey: NEWSLETTER_OFFER_KEY,
    queryFn: async (): Promise<NewsletterOffer | null> => {
      const { data, error } = await supabase.rpc("newsletter_sponsor_offer" as never);
      if (error) {
        if (error.code === "PGRST202") return null;
        throw error;
      }
      return parseNewsletterOffer(data);
    },
    staleTime: 60 * 1000,
    retry: 1,
  });
}

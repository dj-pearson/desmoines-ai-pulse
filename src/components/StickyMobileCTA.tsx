import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  ExternalLink,
  CalendarPlus,
  Phone,
  Navigation,
  Globe,
  Share2,
} from "lucide-react";

type CTAIcon =
  | "external"
  | "calendar"
  | "phone"
  | "directions"
  | "website"
  | "share";

interface CTAAction {
  label: string;
  href?: string;
  /** With an href too, runs as the link is followed (click tracking). */
  onClick?: () => void;
  icon: CTAIcon;
  isExternal?: boolean;
  /** Overrides the default rel, e.g. "sponsored noopener noreferrer" for an affiliate link. */
  rel?: string;
}

interface StickyMobileCTAProps {
  variant: "event" | "restaurant" | "attraction" | "playground" | "hotel";
  primaryAction?: CTAAction;
  secondaryAction?: CTAAction;
  /** One line above the buttons, e.g. "Affiliate link" for a paid one. */
  note?: string;
}

const iconMap = {
  external: ExternalLink,
  calendar: CalendarPlus,
  phone: Phone,
  directions: Navigation,
  website: Globe,
  share: Share2,
};

/**
 * Set on <html> while a bar is on screen. AccessibilityWidget and BackToTop
 * carry the `float-above-sticky-cta` class, which index.css lifts above the
 * bar below lg; without it both sat on the bar's buttons (WEB-UX-081).
 */
const STICKY_CTA_ATTRIBUTE = "data-sticky-cta";

// Counted, not a boolean: during a route change the outgoing page's bar can
// unmount after the incoming page's bar has mounted.
let mountedBars = 0;

function useStickyCtaFlag(shown: boolean) {
  useEffect(() => {
    if (!shown) return;
    const root = document.documentElement;
    mountedBars += 1;
    root.setAttribute(STICKY_CTA_ATTRIBUTE, "");
    return () => {
      mountedBars = Math.max(0, mountedBars - 1);
      if (mountedBars === 0) root.removeAttribute(STICKY_CTA_ATTRIBUTE);
    };
  }, [shown]);
}

export function StickyMobileCTA({
  primaryAction,
  secondaryAction,
  note,
}: StickyMobileCTAProps) {
  const shown = Boolean(primaryAction || secondaryAction);
  useStickyCtaFlag(shown);
  if (!shown) return null;

  const renderButton = (action: CTAAction, isPrimary: boolean) => {
    const Icon = iconMap[action.icon];
    // min-w-0 and a truncating label: Button is whitespace-nowrap, so a long
    // label ("Event listing on catchdesmoines.com") pushed the second button
    // past the right edge of a 375px screen. The full text stays the name.
    const className = cn(
      "flex-1 min-w-0",
      isPrimary && "bg-[#2D1B69] hover:bg-[#2D1B69]/90 text-white"
    );
    const buttonContent = (
      <>
        <Icon className="h-4 w-4 mr-2" />
        <span className="truncate">{action.label}</span>
      </>
    );

    if (action.href) {
      return (
        <Button
          asChild
          className={className}
          variant={isPrimary ? "default" : "outline"}
          size="sm"
        >
          <a
            href={action.href}
            target={action.isExternal ? "_blank" : undefined}
            rel={action.rel ?? (action.isExternal ? "noopener noreferrer" : undefined)}
            onClick={action.onClick}
          >
            {buttonContent}
          </a>
        </Button>
      );
    }

    return (
      <Button
        className={className}
        variant={isPrimary ? "default" : "outline"}
        size="sm"
        onClick={action.onClick}
      >
        {buttonContent}
      </Button>
    );
  };

  return (
    <div
      className="lg:hidden fixed bottom-16 left-0 right-0 z-40 bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80 border-t border-border px-4 py-3 safe-area-bottom"
      role="toolbar"
      aria-label="Quick actions"
    >
      {/* Above the buttons: below them, the phone's tab bar cut into it. */}
      {note && (
        <p className="mx-auto mb-1.5 max-w-lg text-[11px] leading-none text-muted-foreground">{note}</p>
      )}
      <div className="flex gap-3 max-w-lg mx-auto">
        {primaryAction && renderButton(primaryAction, true)}
        {secondaryAction && renderButton(secondaryAction, false)}
      </div>
    </div>
  );
}

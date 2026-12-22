import React, { useId, useState } from 'react';
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { useNewsletterSubscription, NewsletterPreferences } from "@/hooks/useNewsletterSubscription";
import { Mail, Utensils } from "lucide-react";
import { cn } from "@/lib/utils";
import { SpriteIcon } from "@/components/ui/SpriteIcon";
import {
  NEWSLETTER_PROMISE,
  NEWSLETTER_CONFIRM_HEADING,
  NEWSLETTER_CONFIRM_BODY,
} from "@/content/newsletterCopy";
import type { NewsletterSource } from "@/lib/newsletterSources";

/*
 * Copy rule (explore pass 2 WP6 item 4): say only what the weekly send holds.
 * There was no source for "10,000+", no deal is exclusive to subscribers, and
 * no job sends deals, so the "Deals & offers" preference is hidden until the
 * deals digest (plan D11) exists. The promotions value is left as it was so
 * this stays a copy change.
 */

interface NewsletterSignupProps {
  variant?: 'default' | 'compact' | 'hero' | 'footer' | 'modal';
  /** Which form this is; each placement passes its own (WEB-ADS-033). */
  source?: NewsletterSource;
  showPreferences?: boolean;
  className?: string;
  title?: string;
  description?: string;
  onSuccess?: () => void;
}

export function NewsletterSignup({
  variant = 'default',
  source = 'website',
  showPreferences = false,
  className,
  title,
  description,
  onSuccess,
}: NewsletterSignupProps) {
  const { subscribe, loading } = useNewsletterSubscription();
  const [email, setEmail] = useState('');
  const [firstName, setFirstName] = useState('');
  const [submitted, setSubmitted] = useState(false);
  // Placeholders vanish on the first keystroke and are not a name (WEB-UX-068).
  const firstNameId = useId();
  const emailId = useId();
  const [preferences, setPreferences] = useState<NewsletterPreferences>({
    weekly_digest: true,
    event_alerts: true,
    restaurant_updates: true,
    promotions: true,
  });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const success = await subscribe({
      email,
      firstName: firstName || undefined,
      source,
      preferences: showPreferences ? preferences : undefined,
    });

    if (success) {
      setSubmitted(true);
      setEmail('');
      setFirstName('');
      onSuccess?.();
    }
  };

  const togglePreference = (key: keyof NewsletterPreferences) => {
    setPreferences(prev => ({ ...prev, [key]: !prev[key] }));
  };

  // Submitted, not subscribed: the row stays pending until the emailed link is
  // clicked, so this asks for that click instead of announcing a welcome. Same
  // copy for every outcome; see newsletterCopy.ts (WEB-ADS-017).
  if (submitted) {
    return (
      <div role="status" className={cn("text-center py-6", className)}>
        <div className="w-12 h-12 rounded-full bg-primary/10 flex items-center justify-center mx-auto mb-3">
          <Mail className="w-6 h-6 text-primary" aria-hidden="true" />
        </div>
        <h3 className="text-lg font-semibold mb-1">{NEWSLETTER_CONFIRM_HEADING}</h3>
        <p className="text-sm text-muted-foreground max-w-sm mx-auto">
          {NEWSLETTER_CONFIRM_BODY}
        </p>
        <Button
          variant="link"
          onClick={() => setSubmitted(false)}
          className="mt-2 text-sm"
        >
          Subscribe another email
        </Button>
      </div>
    );
  }

  // Compact variant - simple inline form
  if (variant === 'compact') {
    return (
      <form onSubmit={handleSubmit} className={cn("flex gap-2", className)}>
        <Input
          type="email"
          placeholder="Enter your email"
          aria-label="Email address"
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
          className="flex-1"
        />
        <Button type="submit" disabled={loading}>
          {loading ? '...' : 'Subscribe'}
        </Button>
      </form>
    );
  }

  // Footer variant - minimal with just email
  if (variant === 'footer') {
    return (
      <div className={cn("space-y-3", className)}>
        <p className="text-sm font-medium">
          {title || "Stay Updated"}
        </p>
        <form onSubmit={handleSubmit} className="flex gap-2">
          <Input
            type="email"
            placeholder="your@email.com"
            aria-label="Email address"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            className="flex-1 bg-background"
          />
          <Button type="submit" disabled={loading} size="sm" aria-label="Subscribe">
            <Mail className="w-4 h-4" aria-hidden="true" />
          </Button>
        </form>
        <p className="text-xs text-muted-foreground">
          Weekly updates on events, restaurants & more
        </p>
      </div>
    );
  }

  // Hero variant - larger, more prominent
  if (variant === 'hero') {
    return (
      <div className={cn("bg-primary/5 rounded-2xl p-8 text-center", className)}>
        <div className="flex justify-center mb-4">
          <div className="w-14 h-14 rounded-full bg-primary/10 flex items-center justify-center">
            <SpriteIcon name="sparkles" className="w-7 h-7 text-primary" />
          </div>
        </div>
        <h2 className="text-2xl font-bold mb-2">
          {title || "Get the Inside Scoop"}
        </h2>
        <p className="text-muted-foreground mb-6 max-w-md mx-auto">
          {description || NEWSLETTER_PROMISE}
        </p>
        <form onSubmit={handleSubmit} className="max-w-md mx-auto space-y-3">
          <div className="flex gap-2">
            <Input
              type="email"
              placeholder="your@email.com"
              aria-label="Email address"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              className="flex-1"
            />
            <Button type="submit" disabled={loading} size="lg">
              {loading ? 'Subscribing...' : 'Subscribe Free'}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            Free. Unsubscribe anytime.
          </p>
        </form>
      </div>
    );
  }

  // Modal variant - centered with preferences option
  if (variant === 'modal') {
    return (
      <div className={cn("space-y-4", className)}>
        <div className="text-center">
          <div className="w-12 h-12 rounded-full bg-primary/10 flex items-center justify-center mx-auto mb-3">
            <Mail className="w-6 h-6 text-primary" />
          </div>
          <h2 className="text-xl font-bold mb-1">
            {title || "Never Miss a Thing"}
          </h2>
          <p className="text-sm text-muted-foreground">
            {description || "Get weekly updates on the best events, restaurants, and hidden gems in Des Moines."}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor={firstNameId}>First name (optional)</Label>
              <Input
                id={firstNameId}
                type="text"
                autoComplete="given-name"
                value={firstName}
                onChange={(e) => setFirstName(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={emailId}>Email</Label>
              <Input
                id={emailId}
                type="email"
                placeholder="your@email.com"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </div>
          </div>

          {showPreferences && (
            <div className="space-y-2 p-3 bg-muted/50 rounded-lg">
              <p className="text-sm font-medium">I'm interested in:</p>
              <div className="space-y-2">
                <label className="flex items-center gap-2 text-sm cursor-pointer">
                  <Checkbox
                    checked={preferences.event_alerts}
                    onCheckedChange={() => togglePreference('event_alerts')}
                  />
                  <SpriteIcon name="calendar" className="w-4 h-4 text-muted-foreground" />
                  Event updates
                </label>
                <label className="flex items-center gap-2 text-sm cursor-pointer">
                  <Checkbox
                    checked={preferences.restaurant_updates}
                    onCheckedChange={() => togglePreference('restaurant_updates')}
                  />
                  <Utensils className="w-4 h-4 text-muted-foreground" />
                  Restaurant discoveries
                </label>
              </div>
            </div>
          )}

          <Button type="submit" disabled={loading} className="w-full">
            {loading ? 'Subscribing...' : 'Subscribe'}
          </Button>

          <p className="text-xs text-center text-muted-foreground">
            We respect your privacy. Unsubscribe anytime.
          </p>
        </form>
      </div>
    );
  }

  // Default variant - Card with full features
  return (
    <Card className={cn("", className)}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Mail className="w-5 h-5 text-primary" />
          {title || "Subscribe to Our Newsletter"}
        </CardTitle>
        <CardDescription>
          {description || NEWSLETTER_PROMISE}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor={firstNameId}>First name (optional)</Label>
              <Input
                id={firstNameId}
                type="text"
                autoComplete="given-name"
                value={firstName}
                onChange={(e) => setFirstName(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={emailId}>Email</Label>
              <Input
                id={emailId}
                type="email"
                placeholder="your@email.com"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </div>
          </div>

          {showPreferences && (
            <div className="space-y-2 p-4 bg-muted/50 rounded-lg">
              <p className="text-sm font-medium mb-2">I want to receive:</p>
              <div className="grid grid-cols-2 gap-2">
                <label className="flex items-center gap-2 text-sm cursor-pointer">
                  <Checkbox
                    checked={preferences.weekly_digest}
                    onCheckedChange={() => togglePreference('weekly_digest')}
                  />
                  Weekly digest
                </label>
                <label className="flex items-center gap-2 text-sm cursor-pointer">
                  <Checkbox
                    checked={preferences.event_alerts}
                    onCheckedChange={() => togglePreference('event_alerts')}
                  />
                  Event alerts
                </label>
                <label className="flex items-center gap-2 text-sm cursor-pointer">
                  <Checkbox
                    checked={preferences.restaurant_updates}
                    onCheckedChange={() => togglePreference('restaurant_updates')}
                  />
                  Restaurant updates
                </label>
              </div>
            </div>
          )}

          <div className="flex flex-col sm:flex-row gap-3">
            <Button type="submit" disabled={loading} className="flex-1">
              {loading ? (
                'Subscribing...'
              ) : (
                <>
                  <Mail className="w-4 h-4 mr-2" />
                  Subscribe
                </>
              )}
            </Button>
          </div>

          <p className="text-xs text-center text-muted-foreground">
            Free. Unsubscribe anytime.
          </p>
        </form>
      </CardContent>
    </Card>
  );
}

export default NewsletterSignup;

import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { EMBED_THEMES, venueEmbedSnippet, venueEmbedUrl, type EmbedTheme } from "@/lib/venueEmbed";

const THEME_LABEL: Record<EmbedTheme, string> = {
  auto: "Match the visitor's device",
  light: "Light",
  dark: "Dark",
};

interface VenueEmbedCodeProps {
  /** known_venues id, which is what a venue claim holds. */
  venueId: string;
  venueName: string;
}

/** The code a venue pastes into its own site to show its upcoming events (LEAP-003). */
export function VenueEmbedCode({ venueId, venueName }: VenueEmbedCodeProps) {
  const [theme, setTheme] = useState<EmbedTheme>("auto");
  const [status, setStatus] = useState("");
  const codeRef = useRef<HTMLTextAreaElement>(null);
  const themeId = useId();
  const codeId = useId();

  const copy = async () => {
    try {
      // Undefined on insecure origins, and rejects when permission is denied.
      await navigator.clipboard.writeText(venueEmbedSnippet(venueId, venueName, theme));
      setStatus("Code copied.");
    } catch {
      codeRef.current?.focus();
      codeRef.current?.select();
      setStatus("Your browser blocked copying. The code is selected, so copy it from there.");
    }
  };

  return (
    <div className="mt-4 max-w-2xl space-y-3">
      <div>
        <h4 className="text-sm font-semibold">Show your events on your own site</h4>
        <p className="mt-1 text-sm text-muted-foreground">
          Paste this code where you want the list. It shows your next 10 events and updates itself within about
          half an hour of a change here.
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Label htmlFor={themeId}>Colors</Label>
        <select
          id={themeId}
          value={theme}
          onChange={(e) => {
            setTheme(e.target.value as EmbedTheme);
            setStatus("");
          }}
          className="min-h-11 rounded-md border border-input bg-background px-3 text-base md:text-sm"
        >
          {EMBED_THEMES.map((t) => (
            <option key={t} value={t}>
              {THEME_LABEL[t]}
            </option>
          ))}
        </select>
      </div>
      <Label htmlFor={codeId} className="sr-only">
        Embed code for {venueName}
      </Label>
      <Textarea
        id={codeId}
        ref={codeRef}
        readOnly
        rows={4}
        value={venueEmbedSnippet(venueId, venueName, theme)}
        className="font-mono text-xs"
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" className="min-h-11" onClick={copy}>
          Copy code
        </Button>
        <Button asChild variant="ghost" className="min-h-11">
          <a href={venueEmbedUrl(venueId, theme)} target="_blank" rel="noopener">
            Preview
          </a>
        </Button>
        <p role="status" className="text-sm text-muted-foreground">
          {status}
        </p>
      </div>
    </div>
  );
}

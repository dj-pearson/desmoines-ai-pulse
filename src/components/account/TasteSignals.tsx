import { useId, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, X } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useForgetTasteSignal, useTasteSignals } from "@/hooks/useTasteSignals";
import { useUserPreferences } from "@/hooks/useUserPreferences";
import { chipsFor, knownPicks, togglePick } from "@/lib/forYouRerank";
import { handleError } from "@/lib/errorHandler";
import { signalName, signalSentence } from "@/lib/tasteSignals";

interface SignalRowProps {
  children: ReactNode;
  /** Names the button: "Remove Music". */
  name: string;
  disabled: boolean;
  onRemove: (button: HTMLButtonElement) => void;
}

function SignalRow({ children, name, disabled, onRemove }: SignalRowProps) {
  return (
    <li className="flex min-h-11 items-center justify-between gap-3 py-1">
      <span className="min-w-0 break-words text-sm">{children}</span>
      <Button
        type="button"
        variant="ghost"
        className="min-h-11 shrink-0 px-3"
        aria-label={`Remove ${name}`}
        // Not `disabled`: a disabled button drops focus, and the next one could
        // not take it until the save had re-rendered.
        aria-disabled={disabled}
        onClick={(e) => {
          if (!disabled) onRemove(e.currentTarget);
        }}
      >
        <X className="mr-1 h-4 w-4" aria-hidden="true" />
        Remove
      </Button>
    </li>
  );
}

/**
 * Everything that moves events up or down in For You, in words, each with a way
 * to take it back. The list comes from the function the ranking reads, so what
 * is shown is what counts.
 */
export function TasteSignals({ suggestionsOn }: { suggestionsOn: boolean }) {
  const { data: signals, isPending, isError, isFetching, refetch } = useTasteSignals();
  const forget = useForgetTasteSignal();
  const { preferences, updateInterestTags } = useUserPreferences();
  const [savingPick, setSavingPick] = useState(false);
  const [notice, setNotice] = useState("");
  const [failed, setFailed] = useState(false);
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);

  const picks = chipsFor(knownPicks(preferences?.interests?.tags));
  const busy = forget.isPending || savingPick;

  // Deployed after the page: say nothing about signals we cannot read.
  if (signals === null && picks.length === 0) return null;

  /**
   * The button being pressed is about to go. Keep the keyboard in the list: the
   * next Remove, else the one before it, else the heading. Found before the
   * row leaves, focused after.
   */
  const remove = async (run: () => Promise<unknown>, said: string, button?: HTMLButtonElement) => {
    const row = button?.closest("li");
    const neighbour = (row?.nextElementSibling ?? row?.previousElementSibling)?.querySelector("button");
    setNotice("");
    setFailed(false);
    try {
      await run();
      setNotice(said);
      requestAnimationFrame(() => (neighbour?.isConnected ? neighbour : headingRef.current)?.focus());
    } catch {
      setFailed(true);
      requestAnimationFrame(() => button?.focus());
    }
  };

  const removePick = async (id: string) => {
    setSavingPick(true);
    try {
      await updateInterestTags(togglePick(preferences?.interests?.tags, id));
    } catch (error) {
      handleError(error, { component: "TasteSignals", action: "removePick" });
      throw error;
    } finally {
      setSavingPick(false);
    }
  };

  return (
    <section aria-labelledby={headingId} className="space-y-4 border-t pt-6">
      <div className="space-y-1">
        <h3 id={headingId} ref={headingRef} tabIndex={-1} className="text-base font-medium focus-visible:outline-none">
          What shapes your picks
        </h3>
        <p className="max-w-prose text-sm text-muted-foreground">
          Removing a signal keeps your saved events. New activity counts again.
        </p>
      </div>

      {signals === null ? null : isPending ? (
        <div role="status" aria-label="Loading what shapes your picks" className="space-y-2">
          <Skeleton className="h-11 w-full" />
          <Skeleton className="h-11 w-full" />
        </div>
      ) : isError ? (
        <Alert variant="destructive">
          <AlertTriangle className="h-4 w-4" aria-hidden="true" />
          <AlertDescription className="space-y-3">
            <p>We couldn't load your signals.</p>
            <Button type="button" variant="outline" className="min-h-11 text-foreground" disabled={isFetching} onClick={() => void refetch()}>
              {isFetching ? "Trying..." : "Try again"}
            </Button>
          </AlertDescription>
        </Alert>
      ) : signals.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Nothing learned yet. Events you swipe on, save and open will be listed here.
        </p>
      ) : (
        <div className="space-y-2">
          {!suggestionsOn && (
            <p className="rounded-lg bg-muted p-3 text-sm">
              Personalized suggestions are off, so none of these are being used.
            </p>
          )}
          <ul className="divide-y" aria-label="Learned from your activity">
            {signals.map((signal) => (
              <SignalRow
                key={signal.category}
                name={signalName(signal)}
                disabled={busy}
                onRemove={(button) =>
                  void remove(() => forget.mutateAsync(signal.category), `${signalName(signal)} removed.`, button)
                }
              >
                {signalSentence(signal)}
              </SignalRow>
            ))}
          </ul>
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            disabled={busy}
            onClick={() => void remove(() => forget.mutateAsync(undefined), "All signals from your activity removed.")}
          >
            Clear all
          </Button>
        </div>
      )}

      {picks.length > 0 && (
        <div>
          <p className="text-sm text-muted-foreground">
            You picked these on the home page. They move matching events up whether or not suggestions are on.
          </p>
          <ul className="divide-y" aria-label="Picked by you">
            {picks.map((chip) => (
              <SignalRow
                key={chip.id}
                name={chip.label}
                disabled={busy}
                onRemove={(button) => void remove(() => removePick(chip.id), `${chip.label} removed.`, button)}
              >
                {chip.label}
              </SignalRow>
            ))}
          </ul>
        </div>
      )}

      <p role="status" className="text-sm text-muted-foreground">
        {notice}
      </p>
      {failed && (
        <p role="alert" className="text-sm text-destructive">
          That wasn't removed. Try again in a moment.
        </p>
      )}
    </section>
  );
}

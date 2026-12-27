import { useState } from "react";
import { AlertTriangle, Download, Loader2 } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import { handleError } from "@/lib/errorHandler";

const PRIVACY_EMAIL = "privacy@desmoinesinsider.com";

/** What export-user-data returns; only the parts this page reads. */
interface UserDataExport {
  data: Record<string, unknown[]>;
  unavailable?: { table: string; code?: string; message: string }[];
}

type ExportState =
  | { kind: "idle" }
  | { kind: "working" }
  | { kind: "done"; incomplete: { name: string; partial: boolean }[] }
  | { kind: "failed" };

/** "user_event_reminders" -> "event reminders". */
function plainTableName(table: string): string {
  return table.replace(/^user_/, "").replace(/_/g, " ");
}

function downloadJson(value: unknown): void {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `desmoines-insider-data-export-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/**
 * Right of access. The server builds the file (export-user-data), from the same
 * table lists account deletion uses, so the web, iOS and Android copies match.
 * The file is what the server sent, including its own list of what it could not
 * read; that list is also shown here, because nobody opens the JSON to look.
 */
export function DataExportSection() {
  const { user } = useAuth();
  const [state, setState] = useState<ExportState>({ kind: "idle" });
  const working = state.kind === "working";

  const handleExport = async () => {
    setState({ kind: "working" });
    try {
      const { data, error } = await supabase.functions.invoke<UserDataExport>("export-user-data");
      if (error) throw error;
      if (!data || typeof data.data !== "object" || data.data === null) {
        throw new Error("export-user-data returned no data object");
      }
      downloadJson(data);
      setState({
        kind: "done",
        incomplete: (data.unavailable ?? []).map(({ table, code }) => ({
          name: plainTableName(table),
          partial: code === "TRUNCATED",
        })),
      });
    } catch (error) {
      handleError(error, { component: "DataExportSection", action: "export" });
      setState({ kind: "failed" });
    }
  };

  const incomplete = state.kind === "done" ? state.incomplete : [];

  return (
    <div className="rounded-lg border p-4 space-y-3">
      <div className="flex items-start gap-3">
        <Download className="h-5 w-5 text-primary mt-0.5" aria-hidden="true" />
        <div className="flex-1">
          <h3 className="font-semibold text-foreground">Download your data</h3>
          <p className="text-sm text-muted-foreground">
            A JSON file with what we store about your account: your profile, saves, plans, reminders,
            reviews, activity, email history, consent records and subscriptions. It also says which
            records we keep after an account is deleted, and why.
          </p>
        </div>
      </div>

      <Button onClick={() => void handleExport()} disabled={working || !user} variant="outline" className="min-h-11">
        {working ? (
          <Loader2 className="h-4 w-4 mr-2 animate-spin motion-reduce:animate-none" aria-hidden="true" />
        ) : (
          <Download className="h-4 w-4 mr-2" aria-hidden="true" />
        )}
        {working ? "Preparing your file..." : state.kind === "failed" ? "Try again" : "Download my data"}
      </Button>

      <p role="status" className="text-sm text-muted-foreground empty:hidden">
        {working
          ? "Collecting your records. This can take up to a minute."
          : state.kind === "done"
            ? incomplete.length === 0
              ? "Your file has downloaded. Keep it somewhere safe."
              : "Your file has downloaded, but it isn't complete."
            : ""}
      </p>

      {incomplete.length > 0 && (
        <Alert>
          <AlertTriangle className="h-4 w-4" aria-hidden="true" />
          <AlertDescription className="space-y-2">
            <p>These records are missing or cut short:</p>
            <ul className="list-disc pl-5">
              {incomplete.map(({ name, partial }) => (
                <li key={name}>
                  {name}
                  {partial ? " (only some)" : ""}
                </li>
              ))}
            </ul>
            <p>
              Try again later, or email{" "}
              <a href={`mailto:${PRIVACY_EMAIL}`} className="underline underline-offset-2">
                {PRIVACY_EMAIL}
              </a>{" "}
              and we'll send them.
            </p>
          </AlertDescription>
        </Alert>
      )}

      {state.kind === "failed" && (
        <Alert variant="destructive">
          <AlertTriangle className="h-4 w-4" aria-hidden="true" />
          <AlertDescription>
            We couldn't prepare your file, so nothing was downloaded. Try again, or email{" "}
            <a href={`mailto:${PRIVACY_EMAIL}`} className="underline underline-offset-2">
              {PRIVACY_EMAIL}
            </a>
            .
          </AlertDescription>
        </Alert>
      )}
    </div>
  );
}

import { useState } from "react";
import { ExternalLink, Loader2, Pencil, Plus } from "lucide-react";
import { AdminTextField as TextField } from "@/components/admin/AdminTextField";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { isDuplicateSlugError } from "@/hooks/useAdminSeasonalGuides";
import { useAdminTeams, useSaveTeam } from "@/hooks/useAdminTeams";
import { handleError } from "@/lib/errorHandler";
import { toast } from "@/lib/toast";
import {
  buildTeamRow,
  emptyTeamForm,
  formFromTeam,
  slugifyTeamName,
  sportOptions,
  type TeamFormErrors,
  type TeamFormState,
} from "@/lib/teamForm";

const teamPath = (slug: string) => `/sports/${slug}`;

/**
 * Admin list and editor for public.teams, the rows behind /sports
 * (WEB-BE-055). Create and edit only: the table has no DELETE policy.
 */
export function TeamManager() {
  const { data: teams, isLoading, error } = useAdminTeams();
  const save = useSaveTeam();
  const [form, setForm] = useState<TeamFormState | null>(null);
  const [errors, setErrors] = useState<TeamFormErrors>({});
  const [slugTouched, setSlugTouched] = useState(false);

  const open = (next: TeamFormState) => {
    setForm(next);
    setErrors({});
    setSlugTouched(!!next.id);
  };

  const update = <K extends keyof TeamFormState>(key: K, value: TeamFormState[K]) => {
    setForm((f) => {
      if (!f) return f;
      const next = { ...f, [key]: value };
      if (key === "name" && !slugTouched) next.slug = slugifyTeamName(String(value));
      return next;
    });
  };

  const submit = async () => {
    if (!form) return;
    const built = buildTeamRow(form);
    if (!built.row) {
      setErrors(built.errors);
      return;
    }
    try {
      await save.mutateAsync({ id: form.id, row: built.row });
      toast.success(form.id ? "Team saved" : "Team created");
      setForm(null);
    } catch (err) {
      if (isDuplicateSlugError(err)) {
        setErrors({ slug: "Another team already uses this slug." });
        return;
      }
      handleError(err, { component: "TeamManager", action: "save" });
    }
  };

  return (
    <section className="space-y-4" aria-labelledby="teams-heading">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 id="teams-heading" className="text-2xl font-semibold">
            Teams
          </h1>
          <p className="text-sm text-muted-foreground">The teams at /sports.</p>
        </div>
        <Button onClick={() => open(emptyTeamForm())}>
          <Plus className="mr-2 h-4 w-4" aria-hidden="true" />
          New team
        </Button>
      </div>

      {isLoading ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading teams...
        </p>
      ) : error ? (
        <p className="text-sm text-destructive" role="alert">
          Teams could not be loaded. Reload to try again.
        </p>
      ) : !teams || teams.length === 0 ? (
        <p className="text-sm text-muted-foreground">No teams yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Sport</TableHead>
                <TableHead>League</TableHead>
                <TableHead>Venue</TableHead>
                <TableHead>Schedule link</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {teams.map((t) => (
                <TableRow key={t.id}>
                  <TableCell>
                    <div className="font-medium">{t.name}</div>
                    <div className="text-xs text-muted-foreground">{teamPath(t.slug)}</div>
                  </TableCell>
                  <TableCell>{t.sport}</TableCell>
                  <TableCell>{t.league}</TableCell>
                  <TableCell>{t.venue_name ?? "-"}</TableCell>
                  <TableCell>{t.schedule_url ? "Yes" : "Missing"}</TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-1">
                      <Button asChild size="icon" variant="ghost">
                        <a
                          href={teamPath(t.slug)}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label={`View ${t.name}`}
                        >
                          <ExternalLink className="h-4 w-4" aria-hidden="true" />
                        </a>
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={`Edit ${t.name}`}
                        onClick={() => open(formFromTeam(t))}
                      >
                        <Pencil className="h-4 w-4" aria-hidden="true" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      <Dialog open={!!form} onOpenChange={(o) => !o && !save.isPending && setForm(null)}>
        <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{form?.id ? "Edit team" : "New team"}</DialogTitle>
            <DialogDescription>
              Leave an optional field empty rather than guess. The page shows only what is filled in.
            </DialogDescription>
          </DialogHeader>
          {form && (
            <div className="grid gap-4">
              <TextField id="tm-name" label="Name" value={form.name} onChange={(v) => update("name", v)} error={errors.name} />
              <TextField
                id="tm-slug"
                label="Slug"
                value={form.slug}
                onChange={(v) => {
                  setSlugTouched(true);
                  update("slug", v);
                }}
                error={errors.slug}
                disabled={!!form.id}
                hint={form.id ? "Fixed: it is the page's URL." : undefined}
              />
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="grid gap-1.5">
                  <Label htmlFor="tm-sport">Sport</Label>
                  <Select value={form.sport} onValueChange={(v) => update("sport", v)}>
                    <SelectTrigger
                      id="tm-sport"
                      aria-invalid={!!errors.sport}
                      aria-describedby={errors.sport ? "tm-sport-err" : undefined}
                    >
                      <SelectValue placeholder="Choose a sport" />
                    </SelectTrigger>
                    <SelectContent>
                      {sportOptions(form.sport).map((s) => (
                        <SelectItem key={s} value={s}>
                          {s}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {errors.sport && (
                    <p id="tm-sport-err" className="text-xs text-destructive" role="alert">
                      {errors.sport}
                    </p>
                  )}
                </div>
                <TextField
                  id="tm-league"
                  label="League"
                  value={form.league}
                  onChange={(v) => update("league", v)}
                  error={errors.league}
                />
              </div>
              <TextField
                id="tm-venue"
                label="Home venue"
                value={form.venue_name}
                onChange={(v) => update("venue_name", v)}
              />
              <div className="grid gap-1.5">
                <Label htmlFor="tm-desc">Description</Label>
                <Textarea id="tm-desc" rows={3} value={form.description} onChange={(e) => update("description", e.target.value)} />
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <TextField
                  id="tm-website"
                  label="Website"
                  type="url"
                  value={form.website}
                  onChange={(v) => update("website", v)}
                  error={errors.website}
                />
                <TextField
                  id="tm-schedule"
                  label="Schedule URL"
                  type="url"
                  value={form.schedule_url}
                  onChange={(v) => update("schedule_url", v)}
                  error={errors.schedule_url}
                />
              </div>
              <TextField
                id="tm-logo"
                label="Logo URL"
                type="url"
                value={form.logo_url}
                onChange={(v) => update("logo_url", v)}
                error={errors.logo_url}
              />
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setForm(null)} disabled={save.isPending}>
              Cancel
            </Button>
            <Button onClick={() => void submit()} disabled={save.isPending}>
              {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}

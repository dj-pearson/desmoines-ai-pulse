import { useState } from "react";
import { ArrowDown, ArrowUp, ExternalLink, Loader2, Pencil, Plus, Trash2, X } from "lucide-react";
import { AdminTextField as TextField } from "@/components/admin/AdminTextField";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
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
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { useAdminItineraries, useDeleteItinerary, useSaveItinerary } from "@/hooks/useAdminItineraries";
import { isDuplicateSlugError } from "@/hooks/useAdminSeasonalGuides";
import { getDurationLabel, getThemeLabel } from "@/hooks/useItineraries";
import { handleError } from "@/lib/errorHandler";
import { toast } from "@/lib/toast";
import {
  buildItineraryRow,
  emptyItineraryForm,
  emptyStop,
  formFromItinerary,
  ITINERARY_DURATIONS,
  ITINERARY_THEMES,
  moveStop,
  slugifyItineraryTitle,
  STOP_ENTITY_TYPES,
  withCurrent,
  type AdminItinerary,
  type ItineraryFormErrors,
  type ItineraryFormState,
  type StopFormState,
} from "@/lib/itineraryForm";

const itineraryPath = (slug: string) => `/itineraries/${slug}`;

const SELECT_CLASS =
  "h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/**
 * Admin list and editor for public.curated_itineraries, the rows behind
 * /itineraries (WEB-BE-055). Full CRUD: the table's admin policy covers all of it.
 */
export function ItineraryManager() {
  const { data: itineraries, isLoading, error } = useAdminItineraries();
  const save = useSaveItinerary();
  const remove = useDeleteItinerary();
  const [form, setForm] = useState<ItineraryFormState | null>(null);
  const [errors, setErrors] = useState<ItineraryFormErrors>({});
  const [slugTouched, setSlugTouched] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<AdminItinerary | null>(null);

  const open = (next: ItineraryFormState) => {
    setForm(next);
    setErrors({});
    setSlugTouched(!!next.id);
  };

  const update = <K extends keyof ItineraryFormState>(key: K, value: ItineraryFormState[K]) => {
    setForm((f) => {
      if (!f) return f;
      const next = { ...f, [key]: value };
      if (key === "title" && !slugTouched) next.slug = slugifyItineraryTitle(String(value));
      return next;
    });
  };

  const setStops = (fn: (stops: StopFormState[]) => StopFormState[]) =>
    setForm((f) => (f ? { ...f, stops: fn(f.stops) } : f));

  const updateStop = (index: number, key: keyof Omit<StopFormState, "extra">, value: string) =>
    setStops((stops) => stops.map((s, i) => (i === index ? { ...s, [key]: value } : s)));

  const submit = async () => {
    if (!form) return;
    const built = buildItineraryRow(form);
    if (!built.row) {
      setErrors(built.errors);
      return;
    }
    try {
      await save.mutateAsync({ id: form.id, row: built.row });
      toast.success(form.id ? "Itinerary saved" : "Itinerary created");
      setForm(null);
    } catch (err) {
      if (isDuplicateSlugError(err)) {
        setErrors({ slug: "Another itinerary already uses this slug." });
        return;
      }
      handleError(err, { component: "ItineraryManager", action: "save" });
    }
  };

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    try {
      await remove.mutateAsync(pendingDelete.id);
      toast.success("Itinerary deleted");
    } catch (err) {
      handleError(err, { component: "ItineraryManager", action: "delete" });
    } finally {
      setPendingDelete(null);
    }
  };

  return (
    <section className="space-y-4" aria-labelledby="itineraries-heading">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 id="itineraries-heading" className="text-2xl font-semibold">
            Itineraries
          </h1>
          <p className="text-sm text-muted-foreground">
            The plans at /itineraries. Drafts stay hidden until published.
          </p>
        </div>
        <Button onClick={() => open(emptyItineraryForm())}>
          <Plus className="mr-2 h-4 w-4" aria-hidden="true" />
          New itinerary
        </Button>
      </div>

      {isLoading ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading itineraries...
        </p>
      ) : error ? (
        <p className="text-sm text-destructive" role="alert">
          Itineraries could not be loaded. Reload to try again.
        </p>
      ) : !itineraries || itineraries.length === 0 ? (
        <p className="text-sm text-muted-foreground">No itineraries yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Title</TableHead>
                <TableHead>Theme</TableHead>
                <TableHead>Duration</TableHead>
                <TableHead>Stops</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {itineraries.map((it) => (
                <TableRow key={it.id}>
                  <TableCell>
                    <div className="font-medium">{it.title}</div>
                    <div className="text-xs text-muted-foreground">{itineraryPath(it.slug)}</div>
                  </TableCell>
                  <TableCell>{getThemeLabel(it.theme)}</TableCell>
                  <TableCell>{getDurationLabel(it.duration)}</TableCell>
                  <TableCell>{Array.isArray(it.stops) ? it.stops.length : 0}</TableCell>
                  <TableCell>
                    <Badge variant={it.is_published ? "default" : "outline"}>
                      {it.is_published ? "Published" : "Draft"}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-1">
                      {it.is_published && (
                        <Button asChild size="icon" variant="ghost">
                          <a
                            href={itineraryPath(it.slug)}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label={`View ${it.title}`}
                          >
                            <ExternalLink className="h-4 w-4" aria-hidden="true" />
                          </a>
                        </Button>
                      )}
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={`Edit ${it.title}`}
                        onClick={() => open(formFromItinerary(it))}
                      >
                        <Pencil className="h-4 w-4" aria-hidden="true" />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={`Delete ${it.title}`}
                        onClick={() => setPendingDelete(it)}
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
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
        <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{form?.id ? "Edit itinerary" : "New itinerary"}</DialogTitle>
            <DialogDescription>Stops show on the page in the order listed here.</DialogDescription>
          </DialogHeader>
          {form && (
            <div className="grid gap-4">
              <TextField id="it-title" label="Title" value={form.title} onChange={(v) => update("title", v)} error={errors.title} />
              <TextField
                id="it-slug"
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
                  <Label htmlFor="it-theme">Theme</Label>
                  <select id="it-theme" className={SELECT_CLASS} value={form.theme} onChange={(e) => update("theme", e.target.value)}>
                    {withCurrent(ITINERARY_THEMES, form.theme).map((t) => (
                      <option key={t} value={t}>
                        {getThemeLabel(t)}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="it-duration">Duration</Label>
                  <select
                    id="it-duration"
                    className={SELECT_CLASS}
                    value={form.duration}
                    onChange={(e) => update("duration", e.target.value)}
                    aria-invalid={!!errors.duration}
                  >
                    {withCurrent(ITINERARY_DURATIONS, form.duration).map((d) => (
                      <option key={d} value={d}>
                        {getDurationLabel(d)}
                      </option>
                    ))}
                  </select>
                  {errors.duration && (
                    <p className="text-xs text-destructive" role="alert">
                      {errors.duration}
                    </p>
                  )}
                </div>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="it-desc">Description</Label>
                <Textarea id="it-desc" rows={2} value={form.description} onChange={(e) => update("description", e.target.value)} />
              </div>
              <TextField
                id="it-cover"
                label="Cover image URL"
                type="url"
                value={form.cover_image}
                onChange={(v) => update("cover_image", v)}
                error={errors.cover_image}
              />

              <fieldset className="grid gap-3">
                <legend className="mb-1 text-sm font-medium">Stops</legend>
                {form.stops.map((stop, i) => {
                  const se = errors.stopErrors?.[i] ?? {};
                  const n = i + 1;
                  return (
                    <div key={i} className="grid gap-3 rounded-lg border p-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-medium">Stop {n}</span>
                        <div className="flex gap-1">
                          <Button size="icon" variant="ghost" aria-label={`Move stop ${n} up`} disabled={i === 0} onClick={() => setStops((s) => moveStop(s, i, -1))}>
                            <ArrowUp className="h-4 w-4" aria-hidden="true" />
                          </Button>
                          <Button
                            size="icon"
                            variant="ghost"
                            aria-label={`Move stop ${n} down`}
                            disabled={i === form.stops.length - 1}
                            onClick={() => setStops((s) => moveStop(s, i, 1))}
                          >
                            <ArrowDown className="h-4 w-4" aria-hidden="true" />
                          </Button>
                          <Button size="icon" variant="ghost" aria-label={`Remove stop ${n}`} onClick={() => setStops((s) => s.filter((_, j) => j !== i))}>
                            <X className="h-4 w-4" aria-hidden="true" />
                          </Button>
                        </div>
                      </div>
                      <div className="grid gap-3 sm:grid-cols-3">
                        <div className="sm:col-span-2">
                          <TextField id={`it-stop-${i}-name`} label={`Stop ${n} name`} value={stop.name} onChange={(v) => updateStop(i, "name", v)} error={se.name} />
                        </div>
                        <div className="grid gap-1.5">
                          <Label htmlFor={`it-stop-${i}-type`}>Kind</Label>
                          <select
                            id={`it-stop-${i}-type`}
                            className={SELECT_CLASS}
                            value={stop.entity_type}
                            onChange={(e) => updateStop(i, "entity_type", e.target.value)}
                          >
                            {withCurrent(STOP_ENTITY_TYPES, stop.entity_type).map((t) => (
                              <option key={t} value={t}>
                                {getThemeLabel(t)}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                      <TextField
                        id={`it-stop-${i}-time`}
                        label={`Stop ${n} time`}
                        value={stop.time_suggestion}
                        onChange={(v) => updateStop(i, "time_suggestion", v)}
                        error={se.time_suggestion}
                        hint='Like "9:00 AM". The calendar download uses it.'
                      />
                      <div className="grid gap-1.5">
                        <Label htmlFor={`it-stop-${i}-desc`}>Stop {n} description</Label>
                        <Textarea id={`it-stop-${i}-desc`} rows={2} value={stop.description} onChange={(e) => updateStop(i, "description", e.target.value)} />
                      </div>
                      <TextField id={`it-stop-${i}-tips`} label={`Stop ${n} insider tip`} value={stop.tips} onChange={(v) => updateStop(i, "tips", v)} />
                    </div>
                  );
                })}
                {errors.stops && (
                  <p className="text-xs text-destructive" role="alert">
                    {errors.stops}
                  </p>
                )}
                <Button variant="outline" className="justify-self-start" onClick={() => setStops((s) => [...s, emptyStop()])}>
                  <Plus className="mr-2 h-4 w-4" aria-hidden="true" />
                  Add stop
                </Button>
              </fieldset>

              <TextField id="it-seo-title" label="SEO title" value={form.seo_title} onChange={(v) => update("seo_title", v)} />
              <div className="grid gap-1.5">
                <Label htmlFor="it-seo-desc">SEO description</Label>
                <Textarea id="it-seo-desc" rows={2} value={form.seo_description} onChange={(e) => update("seo_description", e.target.value)} />
              </div>
              <div className="flex items-center gap-2">
                <Switch id="it-published" checked={form.is_published} onCheckedChange={(v) => update("is_published", v)} />
                <Label htmlFor="it-published">Published</Label>
              </div>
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

      <AlertDialog open={!!pendingDelete} onOpenChange={(o) => !o && setPendingDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this itinerary?</AlertDialogTitle>
            <AlertDialogDescription>
              {pendingDelete?.title} will be removed and its page will stop existing. To take it down
              without losing it, unpublish it instead.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => void confirmDelete()}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

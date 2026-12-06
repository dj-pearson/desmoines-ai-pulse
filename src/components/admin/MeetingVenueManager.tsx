import { useState } from "react";
import { Loader2, Pencil, Plus } from "lucide-react";
import { AdminTextField as TextField } from "@/components/admin/AdminTextField";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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
import { useAdminMeetingVenues, useSaveMeetingVenue } from "@/hooks/useAdminMeetingVenues";
import { isDuplicateSlugError } from "@/hooks/useAdminSeasonalGuides";
import { getCateringLabel, getVenueTypeLabel } from "@/hooks/useMeetingVenues";
import { handleError } from "@/lib/errorHandler";
import { toast } from "@/lib/toast";
import {
  MEETING_VENUE_CATERING,
  MEETING_VENUE_TYPES,
  NOT_SET,
  buildMeetingVenueRow,
  emptyMeetingVenueForm,
  formFromMeetingVenue,
  slugifyMeetingVenueName,
  type MeetingVenueFormErrors,
  type MeetingVenueFormState,
} from "@/lib/meetingVenueForm";

/**
 * Admin list and editor for public.meeting_venues, the venue cards at
 * /group-travel (WEB-BE-055). Create and edit only: the table has no DELETE
 * policy. Editing needs migration 20261206000030 (the UPDATE policy).
 */
export function MeetingVenueManager() {
  const { data: venues, isLoading, error } = useAdminMeetingVenues();
  const save = useSaveMeetingVenue();
  const [form, setForm] = useState<MeetingVenueFormState | null>(null);
  const [errors, setErrors] = useState<MeetingVenueFormErrors>({});
  const [slugTouched, setSlugTouched] = useState(false);

  const open = (next: MeetingVenueFormState) => {
    setForm(next);
    setErrors({});
    setSlugTouched(!!next.id);
  };

  const update = <K extends keyof MeetingVenueFormState>(key: K, value: MeetingVenueFormState[K]) => {
    setForm((f) => {
      if (!f) return f;
      const next = { ...f, [key]: value };
      if (key === "name" && !slugTouched) next.slug = slugifyMeetingVenueName(String(value));
      return next;
    });
  };

  const submit = async () => {
    if (!form) return;
    const built = buildMeetingVenueRow(form);
    if (!built.row) {
      setErrors(built.errors);
      return;
    }
    try {
      await save.mutateAsync({ id: form.id, row: built.row });
      toast.success(form.id ? "Venue saved" : "Venue created");
      setForm(null);
    } catch (err) {
      if (isDuplicateSlugError(err)) {
        setErrors({ slug: "Another meeting venue already uses this slug." });
        return;
      }
      handleError(err, { component: "MeetingVenueManager", action: "save" });
    }
  };

  return (
    <section className="space-y-4" aria-labelledby="meeting-venues-heading">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 id="meeting-venues-heading" className="text-2xl font-semibold">
            Meeting venues
          </h1>
          <p className="text-sm text-muted-foreground">The venues planners see at /group-travel.</p>
        </div>
        <Button onClick={() => open(emptyMeetingVenueForm())}>
          <Plus className="mr-2 h-4 w-4" aria-hidden="true" />
          New meeting venue
        </Button>
      </div>

      {isLoading ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading meeting venues...
        </p>
      ) : error ? (
        <p className="text-sm text-destructive" role="alert">
          Meeting venues could not be loaded. Reload to try again.
        </p>
      ) : !venues || venues.length === 0 ? (
        <p className="text-sm text-muted-foreground">No meeting venues yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Capacity</TableHead>
                <TableHead>Catering</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {venues.map((v) => (
                <TableRow key={v.id}>
                  <TableCell>
                    <div className="font-medium">{v.name}</div>
                    <div className="text-xs text-muted-foreground">{v.slug}</div>
                  </TableCell>
                  <TableCell>{v.venue_type ? getVenueTypeLabel(v.venue_type) : "-"}</TableCell>
                  <TableCell>{v.max_capacity !== null ? v.max_capacity.toLocaleString("en-US") : "-"}</TableCell>
                  <TableCell>{v.catering ? getCateringLabel(v.catering) : "-"}</TableCell>
                  <TableCell className="text-right">
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`Edit ${v.name}`}
                      onClick={() => open(formFromMeetingVenue(v))}
                    >
                      <Pencil className="h-4 w-4" aria-hidden="true" />
                    </Button>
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
            <DialogTitle>{form?.id ? "Edit meeting venue" : "New meeting venue"}</DialogTitle>
            <DialogDescription>
              Leave a field empty rather than guess. The card shows only what is filled in.
            </DialogDescription>
          </DialogHeader>
          {form && (
            <div className="grid gap-4">
              <TextField id="mv-name" label="Name" value={form.name} onChange={(v) => update("name", v)} error={errors.name} />
              <TextField
                id="mv-slug"
                label="Slug"
                value={form.slug}
                onChange={(v) => {
                  setSlugTouched(true);
                  update("slug", v);
                }}
                error={errors.slug}
                disabled={!!form.id}
                hint={form.id ? "Fixed once the venue exists." : undefined}
              />
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="grid gap-1.5">
                  <Label htmlFor="mv-type">Venue type</Label>
                  <Select
                    value={form.venue_type}
                    onValueChange={(v) => update("venue_type", v as MeetingVenueFormState["venue_type"])}
                  >
                    <SelectTrigger id="mv-type">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NOT_SET}>Not set</SelectItem>
                      {MEETING_VENUE_TYPES.map((t) => (
                        <SelectItem key={t} value={t}>
                          {getVenueTypeLabel(t)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="mv-catering">Catering</Label>
                  <Select
                    value={form.catering}
                    onValueChange={(v) => update("catering", v as MeetingVenueFormState["catering"])}
                  >
                    <SelectTrigger id="mv-catering">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NOT_SET}>Not set</SelectItem>
                      {MEETING_VENUE_CATERING.map((c) => (
                        <SelectItem key={c} value={c}>
                          {getCateringLabel(c)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <TextField
                  id="mv-capacity"
                  label="Maximum capacity (people)"
                  inputMode="numeric"
                  value={form.max_capacity}
                  onChange={(v) => update("max_capacity", v)}
                  error={errors.max_capacity}
                  hint="The /group-travel capacity filter reads this."
                />
                <TextField
                  id="mv-sqft"
                  label="Event space (sq ft)"
                  inputMode="numeric"
                  value={form.sq_footage}
                  onChange={(v) => update("sq_footage", v)}
                  error={errors.sq_footage}
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="mv-desc">Description</Label>
                <Textarea id="mv-desc" rows={3} value={form.description} onChange={(e) => update("description", e.target.value)} />
              </div>
              <TextField
                id="mv-website"
                label="Website"
                type="url"
                value={form.website}
                onChange={(v) => update("website", v)}
                error={errors.website}
              />
              <div className="flex items-center gap-2">
                <Checkbox
                  id="mv-av"
                  checked={form.av_equipment}
                  onCheckedChange={(c) => update("av_equipment", c === true)}
                />
                <Label htmlFor="mv-av">A/V equipment on site</Label>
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
    </section>
  );
}

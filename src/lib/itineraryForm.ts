/**
 * Form model for the itinerary editor at /admin/itineraries (WEB-BE-055).
 *
 * public.curated_itineraries backs /itineraries and /itineraries/:slug and was
 * filled only by its seed migration (20260228000000). Its "Admins can manage
 * itineraries" policy allows insert, update and delete.
 *
 * The slug is fixed once an itinerary exists: it is the public URL.
 *
 * stops is a JSON array read by ItineraryDetail (and its .ics export). Each
 * stop is written back with order = its position, and any key the form does
 * not edit (entity_id today) is carried through unchanged.
 */
import { absoluteHttpUrl } from "@/lib/seasonalGuideForm";
import { SLUG_RE, slugifyVenueName } from "@/lib/venuePageForm";

/** The table's CHECK values. Anything else is refused by Postgres. */
export const ITINERARY_DURATIONS = ["half-day", "full-day", "weekend", "3-day"] as const;
export const ITINERARY_THEMES = [
  "general",
  "romance",
  "family",
  "food-drink",
  "arts-culture",
  "adventure",
  "sports",
] as const;

/** ItineraryDetail draws an icon for these two; any other value gets the map pin. */
export const STOP_ENTITY_TYPES = ["attraction", "restaurant", "other"] as const;

/** time_suggestion feeds the .ics export, which reads only "9:00 AM"-style times. */
const STOP_TIME_RE = /^(0?[1-9]|1[0-2]):[0-5]\d\s?(AM|PM)$/i;

export interface AdminItineraryStop {
  order?: number;
  entity_type?: string;
  name?: string;
  description?: string;
  time_suggestion?: string;
  tips?: string;
  [key: string]: unknown;
}

export interface AdminItinerary {
  id: string;
  title: string;
  slug: string;
  description: string | null;
  duration: string;
  theme: string;
  cover_image: string | null;
  stops: AdminItineraryStop[] | null;
  seo_title: string | null;
  seo_description: string | null;
  is_published: boolean | null;
  updated_at: string | null;
}

export interface StopFormState {
  name: string;
  entity_type: string;
  time_suggestion: string;
  description: string;
  tips: string;
  /** Keys the form does not edit, written back as they were. */
  extra: Record<string, unknown>;
}

export interface ItineraryFormState {
  id?: string;
  title: string;
  slug: string;
  description: string;
  duration: string;
  theme: string;
  cover_image: string;
  seo_title: string;
  seo_description: string;
  is_published: boolean;
  stops: StopFormState[];
}

export interface ItineraryStopRow {
  [key: string]: unknown;
  order: number;
  entity_type: string;
  name: string;
  description: string;
  time_suggestion: string;
  tips: string;
}

export type ItineraryRow = {
  title: string;
  slug: string;
  description: string | null;
  duration: string;
  theme: string;
  cover_image: string | null;
  stops: ItineraryStopRow[];
  seo_title: string | null;
  seo_description: string | null;
  is_published: boolean;
};

export type ItineraryFormErrors = Partial<Record<Exclude<keyof ItineraryFormState, "stops">, string>> & {
  stops?: string;
  /** Per stop, by index. */
  stopErrors?: Record<number, Partial<Record<"name" | "time_suggestion", string>>>;
};

export const slugifyItineraryTitle = slugifyVenueName;

export function emptyStop(): StopFormState {
  return { name: "", entity_type: "attraction", time_suggestion: "", description: "", tips: "", extra: {} };
}

export function emptyItineraryForm(): ItineraryFormState {
  return {
    title: "",
    slug: "",
    description: "",
    duration: "full-day",
    theme: "general",
    cover_image: "",
    seo_title: "",
    seo_description: "",
    is_published: false,
    stops: [emptyStop()],
  };
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");

function stopFromRow(stop: AdminItineraryStop): StopFormState {
  const { order: _order, entity_type, name, description, time_suggestion, tips, ...extra } = stop;
  return {
    name: str(name),
    entity_type: str(entity_type) || "other",
    time_suggestion: str(time_suggestion),
    description: str(description),
    tips: str(tips),
    extra,
  };
}

export function formFromItinerary(it: AdminItinerary): ItineraryFormState {
  const stops = Array.isArray(it.stops)
    ? [...it.stops].sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0)).map(stopFromRow)
    : [];
  return {
    id: it.id,
    title: it.title,
    slug: it.slug,
    description: it.description ?? "",
    duration: it.duration,
    theme: it.theme,
    cover_image: it.cover_image ?? "",
    seo_title: it.seo_title ?? "",
    seo_description: it.seo_description ?? "",
    is_published: it.is_published === true,
    stops,
  };
}

/** The choices for a select: the known ones, plus the row's own if it is outside them. */
export function withCurrent(known: readonly string[], current: string): string[] {
  return current && !known.includes(current) ? [...known, current] : [...known];
}

/** Moves stops[index] by delta (-1 up, +1 down); out of range returns the list unchanged. */
export function moveStop(stops: StopFormState[], index: number, delta: number): StopFormState[] {
  const target = index + delta;
  if (index < 0 || index >= stops.length || target < 0 || target >= stops.length) return stops;
  const next = [...stops];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

const orNull = (s: string): string | null => (s.trim() ? s.trim() : null);

/** row is null exactly when errors has an entry. */
export interface BuiltItineraryRow {
  row: ItineraryRow | null;
  errors: ItineraryFormErrors;
}

export function buildItineraryRow(form: ItineraryFormState): BuiltItineraryRow {
  const errors: ItineraryFormErrors = {};
  const title = form.title.trim();
  const slug = form.slug.trim();
  if (!title) errors.title = "Title is required.";
  if (!slug) errors.slug = "Slug is required.";
  else if (!SLUG_RE.test(slug)) {
    errors.slug = "Use lowercase letters, numbers and single hyphens, e.g. date-day.";
  }
  if (!(ITINERARY_DURATIONS as readonly string[]).includes(form.duration)) errors.duration = "Choose a duration.";
  if (!form.theme.trim()) errors.theme = "Choose a theme.";
  const cover = form.cover_image.trim();
  if (cover && !absoluteHttpUrl(cover)) errors.cover_image = "Use a full https:// URL, or leave it empty.";

  const stopErrors: NonNullable<ItineraryFormErrors["stopErrors"]> = {};
  form.stops.forEach((s, i) => {
    const e: Partial<Record<"name" | "time_suggestion", string>> = {};
    if (!s.name.trim()) e.name = "Each stop needs a name.";
    const time = s.time_suggestion.trim();
    if (time && !STOP_TIME_RE.test(time)) e.time_suggestion = 'Use a time like "9:00 AM", or leave it empty.';
    if (Object.keys(e).length > 0) stopErrors[i] = e;
  });
  if (Object.keys(stopErrors).length > 0) errors.stopErrors = stopErrors;
  // A published page with no stops renders an empty plan.
  if (form.is_published && form.stops.length === 0) errors.stops = "A published itinerary needs at least one stop.";

  if (Object.keys(errors).length > 0) return { row: null, errors };

  return {
    errors,
    row: {
      title,
      slug,
      description: orNull(form.description),
      duration: form.duration,
      theme: form.theme.trim(),
      cover_image: orNull(cover),
      stops: form.stops.map((s, i) => ({
        ...s.extra,
        order: i + 1,
        entity_type: s.entity_type.trim() || "other",
        name: s.name.trim(),
        description: s.description.trim(),
        time_suggestion: s.time_suggestion.trim(),
        tips: s.tips.trim(),
      })),
      seo_title: orNull(form.seo_title),
      seo_description: orNull(form.seo_description),
      is_published: form.is_published,
    },
  };
}

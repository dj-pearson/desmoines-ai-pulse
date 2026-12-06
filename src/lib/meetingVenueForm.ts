/**
 * Form model for the meeting venue editor at /admin/meeting-venues
 * (WEB-BE-055).
 *
 * public.meeting_venues backs the venue cards at /group-travel and was filled
 * only by its seed migration (20260228000007). RLS allows admin insert and,
 * from migration 20261206000030, admin update; there is no delete.
 *
 * The form edits the columns a /group-travel card renders. The others
 * (min_capacity, amenities, contact_email, image_url, latitude, longitude)
 * are never written, so an edit keeps whatever the row has.
 *
 * The slug is fixed once a venue exists, matching the other page editors.
 */
import { absoluteHttpUrl } from "@/lib/seasonalGuideForm";
import { SLUG_RE, slugifyVenueName } from "@/lib/venuePageForm";

/** The CHECK constraints on public.meeting_venues. */
export const MEETING_VENUE_TYPES = ["conference_center", "hotel", "unique_venue", "outdoor"] as const;
export const MEETING_VENUE_CATERING = ["in_house", "external", "both"] as const;
export type MeetingVenueType = (typeof MEETING_VENUE_TYPES)[number];
export type MeetingVenueCatering = (typeof MEETING_VENUE_CATERING)[number];

/** Select value meaning "not set", since both columns are nullable. */
export const NOT_SET = "none";

export interface AdminMeetingVenue {
  id: string;
  name: string;
  slug: string;
  venue_type: string | null;
  max_capacity: number | null;
  sq_footage: number | null;
  catering: string | null;
  av_equipment: boolean | null;
  website: string | null;
  description: string | null;
}

export interface MeetingVenueFormState {
  id?: string;
  name: string;
  slug: string;
  venue_type: MeetingVenueType | typeof NOT_SET;
  catering: MeetingVenueCatering | typeof NOT_SET;
  max_capacity: string;
  sq_footage: string;
  av_equipment: boolean;
  website: string;
  description: string;
}

export type MeetingVenueRow = {
  name: string;
  slug: string;
  venue_type: MeetingVenueType | null;
  catering: MeetingVenueCatering | null;
  max_capacity: number | null;
  sq_footage: number | null;
  av_equipment: boolean;
  website: string | null;
  description: string | null;
};

export type MeetingVenueFormErrors = Partial<Record<keyof MeetingVenueFormState, string>>;

export const slugifyMeetingVenueName = slugifyVenueName;

/** Past the Iowa Events Center's 15,000 and its 225,000 sq ft hall, with room. */
export const MAX_CAPACITY = 50000;
export const MAX_SQ_FOOTAGE = 1000000;

export function emptyMeetingVenueForm(): MeetingVenueFormState {
  return {
    name: "",
    slug: "",
    venue_type: NOT_SET,
    catering: NOT_SET,
    max_capacity: "",
    sq_footage: "",
    av_equipment: false,
    website: "",
    description: "",
  };
}

function oneOf<T extends string>(values: readonly T[], value: string | null): value is T {
  return !!value && (values as readonly string[]).includes(value);
}

const str = (n: number | null): string => (n === null || n === undefined ? "" : String(n));

export function formFromMeetingVenue(venue: AdminMeetingVenue): MeetingVenueFormState {
  return {
    id: venue.id,
    name: venue.name,
    slug: venue.slug,
    venue_type: oneOf(MEETING_VENUE_TYPES, venue.venue_type) ? venue.venue_type : NOT_SET,
    catering: oneOf(MEETING_VENUE_CATERING, venue.catering) ? venue.catering : NOT_SET,
    max_capacity: str(venue.max_capacity),
    sq_footage: str(venue.sq_footage),
    av_equipment: !!venue.av_equipment,
    website: venue.website ?? "",
    description: venue.description ?? "",
  };
}

const orNull = (s: string): string | null => (s.trim() ? s.trim() : null);

/** A whole number from 1 to max, null for empty, or undefined when invalid. */
function wholeNumber(raw: string, max: number): number | null | undefined {
  const value = raw.trim().replace(/,/g, "");
  if (!value) return null;
  if (!/^\d+$/.test(value)) return undefined;
  const n = Number(value);
  return n >= 1 && n <= max ? n : undefined;
}

/** row is null exactly when errors has an entry. */
export interface BuiltMeetingVenueRow {
  row: MeetingVenueRow | null;
  errors: MeetingVenueFormErrors;
}

export function buildMeetingVenueRow(form: MeetingVenueFormState): BuiltMeetingVenueRow {
  const errors: MeetingVenueFormErrors = {};
  const name = form.name.trim();
  const slug = form.slug.trim();
  if (!name) errors.name = "Name is required.";
  if (!slug) errors.slug = "Slug is required.";
  else if (!SLUG_RE.test(slug)) {
    errors.slug = "Use lowercase letters, numbers and single hyphens, e.g. iowa-events-center.";
  }

  const capacity = wholeNumber(form.max_capacity, MAX_CAPACITY);
  if (capacity === undefined) {
    errors.max_capacity = `Use a whole number of people from 1 to ${MAX_CAPACITY.toLocaleString("en-US")}, or leave it empty.`;
  }
  const sqFootage = wholeNumber(form.sq_footage, MAX_SQ_FOOTAGE);
  if (sqFootage === undefined) {
    errors.sq_footage = `Use whole square feet from 1 to ${MAX_SQ_FOOTAGE.toLocaleString("en-US")}, or leave it empty.`;
  }

  const website = form.website.trim();
  if (website && !absoluteHttpUrl(website)) errors.website = "Use a full https:// URL, or leave it empty.";

  if (Object.keys(errors).length > 0) return { row: null, errors };

  return {
    errors,
    row: {
      name,
      slug,
      venue_type: form.venue_type === NOT_SET ? null : form.venue_type,
      catering: form.catering === NOT_SET ? null : form.catering,
      max_capacity: capacity ?? null,
      sq_footage: sqFootage ?? null,
      av_equipment: form.av_equipment,
      website: orNull(website),
      description: orNull(form.description),
    },
  };
}
